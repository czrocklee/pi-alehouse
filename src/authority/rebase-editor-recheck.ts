// Fresh deny-only samples for the exact managed rebase editor. No cached
// policy stamps, session rules, yolo, prompts or authorizers participate.
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { AccessPath } from "#src/access-intent/access-path";
import { effectiveDecider, type DecisionSource } from "#src/authority/decision-source";
import {
  normalizeFlatPermissionValue,
  stripJsonComments,
  validateUnifiedConfig,
} from "#src/config/config-loader";
import type { ResolvedPolicyPaths } from "#src/config/policy-loader";
import { extractFrontmatter, parseSimpleYamlMap } from "#src/config/yaml-frontmatter";
import type { PathFlavor } from "#src/path/path-flavor";
import type { PathNormalizer } from "#src/path/path-normalizer";
import { getManagedResourceProtection } from "#src/policy/managed-resource-protection";
import { PermissionManager } from "#src/policy/permission-manager";
import { rebaseBashSpellings } from "./git-invocation";
import { readRebasePolicyFile } from "./rebase-policy-files";

export type RebaseEditorCheck = () => string | true;
export type RebaseEditorFinish = (result: string | true, phase: string) => void;
export type RebaseEditorPrompt = {
  check: RebaseEditorCheck;
  afterApproval?: RebaseEditorCheck;
  deferReview?: (finish: RebaseEditorFinish) => void;
};
export type RebaseEditorGate = {
  check: (includeTarget?: boolean) => string | true;
  servingChecks: RebaseEditorCheck[];
  commands?: { source: string; command: string };
  sessionId: string | null;
  bindWorktree?: (
    normalizer: PathNormalizer,
    cwd: string,
    agent: string | null,
  ) => RebaseWorktree | undefined;
  worktree?: RebaseWorktree;
  // Set only by the real Bash gate, under its original request ID.
  finish?: RebaseEditorFinish;
};

export type RebaseWorktree = {
  caller: string;
  path: AccessPath;
  external: boolean;
  stable(): boolean;
};

// Bind the actual -C operand without substituting it for the session cwd.
// Do not treat an arbitrary subdirectory as a worktree. The normal Bash
// trust boundary still includes Git's interpretation of repository metadata.
export function bindRebaseWorktree(
  normalizer: PathNormalizer,
  cwd: string,
  target: string,
): RebaseWorktree {
  if (normalizer.resolveBase("") !== normalizer.flavor.impl.resolve(cwd))
    throw new Error("Wrong Bash permission working directory");
  const path = normalizer.forBashLiteral(target);
  const sample = () => {
    const caller = realpathSync(cwd);
    const directory = realpathSync(target);
    if (path.value() !== target || path.boundaryValue() !== directory)
      throw new Error("Unverified Git worktree path");
    const callerRoot = lstatSync(caller, { bigint: true });
    const root = lstatSync(directory, { bigint: true });
    const git = lstatSync(join(directory, ".git"), { bigint: true });
    if (!callerRoot.isDirectory() || !root.isDirectory() || !(git.isDirectory() || git.isFile()))
      throw new Error("Expected a worktree with a direct .git entry");
    return { caller, callerRoot, root, git };
  };
  const before = sample();
  return {
    caller: cwd,
    path,
    external: !normalizer.isWithinDirectory(path.boundaryValue(), before.caller),
    stable() {
      try {
        const { caller, callerRoot, root, git } = sample();
        return (
          caller === before.caller &&
          callerRoot.dev === before.callerRoot.dev &&
          callerRoot.ino === before.callerRoot.ino &&
          root.dev === before.root.dev &&
          root.ino === before.root.ino &&
          git.dev === before.git.dev &&
          git.ino === before.git.ino &&
          (!git.isFile() || git.ctimeNs === before.git.ctimeNs)
        );
      } catch {
        return false;
      }
    },
  };
}

export type RebaseHandoff = {
  sessionId: string;
  agentName: string | null;
  source: string;
  command: string;
  surface: string;
  worktree?: RebaseWorktree;
  active: () => boolean;
  requesterCheck: RebaseEditorCheck;
  targetSessionId?: string;
  servingCheck?: RebaseEditorCheck;
  onFinish: (record: RebaseEditorFinish) => void;
  finish: RebaseEditorFinish;
};

// Matched Alehouse workers and their serving parent run in one process, even
// though permission responses travel over files. The index is live only
// while the child is waiting. Its own one-use plan can retain a fresh check
// installed by the known serving authority on an affirmative response.
const handoffKey = Symbol.for("pi-alehouse:git-rebase-editor-handoffs:v1");
const globals = globalThis as Record<symbol, unknown>;
if (globals[handoffKey] === undefined)
  Object.defineProperty(globals, handoffKey, { value: new Map<string, RebaseHandoff>() });
const handoffs = globals[handoffKey];
if (!(handoffs instanceof Map)) throw new Error("Git rebase editor handoff registry unavailable.");
const pendingHandoffs: Map<string, RebaseHandoff> = handoffs;

export function beginRebaseHandoff(
  id: string,
  sessionId: string,
  agentName: string | null,
  source: string,
  command: string,
  surface: string,
  requesterCheck: RebaseEditorCheck,
  worktree?: RebaseWorktree,
) {
  if (pendingHandoffs.has(id)) throw new Error("Duplicate rebase permission request ID.");
  const records: RebaseEditorFinish[] = [];
  let terminal: Parameters<RebaseEditorFinish> | undefined;
  const active = () => !terminal && pendingHandoffs.get(id) === handoff;
  const notify = (record: RebaseEditorFinish, outcome: Parameters<RebaseEditorFinish>) => {
    try {
      record(...outcome);
    } catch {
      // Reporting or a failed optional grant cannot turn a refusal into an allow.
    }
  };
  const handoff: RebaseHandoff = {
    sessionId,
    agentName,
    source,
    command,
    surface,
    worktree,
    active,
    requesterCheck,
    onFinish(record) {
      // A requester can time out while the serving authority is still unwinding.
      if (terminal) notify(record, terminal);
      else records.push(record);
    },
    finish(result, phase) {
      if (terminal) return;
      terminal = [result, phase];
      for (const record of records.splice(0)) notify(record, terminal);
    },
  };
  pendingHandoffs.set(id, handoff);
  return {
    unlink() {
      if (pendingHandoffs.get(id) === handoff) pendingHandoffs.delete(id);
    },
    checkServing(): string | true {
      if (typeof terminal?.[0] === "string") return terminal[0];
      if (!handoff.targetSessionId) return true; // This ask was not relayed.
      return handoff.servingCheck?.() ?? "Cannot verify the affirmative serving rebase approval.";
    },
    finish: handoff.finish,
  };
}

// The actual forwarding authorizer fixes the target, not the response file.
export function bindRebaseHandoffTarget(id: string, sessionId: string, targetSessionId: string) {
  const handoff = pendingHandoffs.get(id);
  if (!handoff) return true;
  if (handoff.sessionId !== sessionId || handoff.targetSessionId) return false;
  handoff.targetSessionId = targetSessionId;
  return true;
}

export function findRebaseHandoff(
  id: string,
  sessionId: string,
  targetSessionId: string,
): RebaseHandoff | undefined {
  const handoff = pendingHandoffs.get(id);
  if (handoff?.sessionId === sessionId && handoff.targetSessionId === targetSessionId)
    return handoff;
}

export const rebaseEditorDecider = {
  kind: "rule",
  surface: "bash",
  pattern: null,
  origin: "fail-closed",
} as const;

// Forwarded deciders cross JSON and may be wrapped by one or more hops.
export function isRebaseEditorPolicyBlock(decision: DecisionSource): boolean {
  const source = effectiveDecider(decision);
  return (
    source.kind === "rule" &&
    source.surface === "bash" &&
    source.pattern === null &&
    source.origin === "fail-closed"
  );
}

function currentPermission(path: string | null, format: "global" | "project" | "agent") {
  if (!path) return {};
  const text = readRebasePolicyFile(path, format !== "global");
  if (text === undefined) return {};
  if (format === "agent") {
    const markdown = text.replace(/\r\n/g, "\n");
    if (markdown === "---" || markdown.startsWith("---\n")) {
      // Share the authority's extraction boundary. It tolerates missing or
      // non-line closing markers; on this path such an ambiguous file blocks.
      const frontmatter = extractFrontmatter(markdown);
      if (!/^\n---(?:\n|$)/.test(markdown.slice(4 + frontmatter.length)))
        throw new Error("Unverified agent policy frontmatter");
      const permission = parseSimpleYamlMap(frontmatter).permission;
      if (validateUnifiedConfig({ permission }).issues.length)
        throw new Error("Unverified rebase agent policy configuration");
      return { permission: normalizeFlatPermissionValue(permission) };
    }
    return {};
  }
  const { config, issues } = validateUnifiedConfig(JSON.parse(stripJsonComments(text)));
  if (issues.length) throw new Error("Unverified rebase policy configuration");
  return { permission: config.permission };
}

export function recheckRebaseEditorPolicy(
  paths: ResolvedPolicyPaths,
  flavor: PathFlavor,
  agentName: string | undefined,
  source: string,
  execution: string,
  worktree?: RebaseWorktree,
): string | true {
  try {
    const scopedAgent = (dir: string | null) =>
      currentPermission(dir && agentName ? join(dir, `${agentName}.md`) : null, "agent");
    const global = currentPermission(paths.globalConfigPath, "global");
    const project = currentPermission(paths.projectConfigPath, "project");
    const agent = scopedAgent(paths.agentsDir);
    const projectAgent = scopedAgent(paths.projectAgentsDir);
    const policy = new PermissionManager({
      flavor,
      resourceProtection: getManagedResourceProtection(),
      policyLoader: {
        loadGlobalConfig: () => global,
        loadProjectConfig: () => project,
        loadAgentConfig: () => agent,
        loadProjectAgentConfig: () => projectAgent,
        getConfiguredMcpServerNames: () => [],
        getCacheStamp: () => "rebase-sample",
        getConfigIssues: () => [],
        getResolvedPolicyPaths: () => paths,
      },
    });
    for (const command of rebaseBashSpellings(source, [execution])) {
      const restricted = policy.checkGitBashRestriction(command, agentName);
      const ordinary = policy.check(
        { kind: "tool", surface: "bash", input: { command }, agentName },
        undefined,
        { excludeAllowRules: true },
      );
      if (restricted?.state === "deny" || ordinary.state === "deny")
        return "Current Bash policy denies this rebase continuation.";
    }
    if (worktree) {
      const surfaces = worktree.external
        ? ["path_read", "path_write", "external_directory_read", "external_directory_write"]
        : ["path_read", "path_write"];
      for (const surface of surfaces) {
        const result = policy.check({
          kind: "path-values",
          surface,
          values: worktree.path.matchValues(),
          agentName,
        });
        if (
          result.state === "deny" &&
          (surface.startsWith("external_") || result.matchedPattern !== undefined)
        )
          return result.reason ?? `Current ${surface} policy denies this rebase continuation.`;
      }
    }
    return true;
  } catch {
    return "Cannot verify the current Bash policies for this rebase continuation.";
  }
}
