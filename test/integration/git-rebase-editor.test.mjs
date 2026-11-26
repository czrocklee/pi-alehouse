// Replay rebase commands through the actual generated tool gates and fake Bash.
// Real Git is used only for read-only queries in an owned temporary tree.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createBashTool, ExtensionRunner } from "@earendil-works/pi-coding-agent";
import { packageRoot, resolveGit } from "../../bin/runtime-support.mjs";

const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "alehouse-rebase-editor-")));
const agentDir = join(root, "agent"),
  cwd = join(root, "project");
const configPath = join(agentDir, "extensions/pi-permission-system/config.json");
fs.mkdirSync(join(configPath, ".."), { recursive: true });
fs.mkdirSync(join(agentDir, "agents"));
fs.mkdirSync(cwd);
for (const agent of ["editor", "researcher"])
  fs.copyFileSync(
    join(packageRoot, `generated/agents/${agent}.md`),
    join(agentDir, `agents/${agent}.md`),
  );
const seed = JSON.parse(fs.readFileSync(join(packageRoot, "resources/permissions.json"), "utf8"));
const env = { ...process.env };
Object.assign(process.env, { HOME: root, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" });
delete process.env.PI_JEV_API_KEY_FILE;

// Stable dispatchers installed before either Jiti graph loads. Editor path
// metadata is synthetic (including the NixOS symlink chain); unrelated IO is real.
const lstat = fs.lstatSync,
  readlink = fs.readlinkSync,
  access = fs.accessSync,
  unlink = fs.unlinkSync;
let onUnlink;
const editorPath = "/run/current-system/sw/bin/true";
const symlink = (target, uid = 0) => ({ kind: "symlink", target, uid, mode: 0o777 });
const dir = (mode = 0o755, uid = 0) => ({ kind: "directory", uid, mode });
const file = (mode = 0o555, uid = 0) => ({ kind: "file", uid, mode });
const osLayout = new Map([
  ["/", dir()],
  ["/bin", dir()],
  ["/bin/true", null],
  ["/usr", dir()],
  ["/usr/bin", dir()],
  ["/usr/bin/true", null],
  ["/run", dir()],
  ["/run/current-system", symlink("/nix/store/test-system")],
  ["/nix", dir()],
  ["/nix/store", dir(0o1775)],
  ["/nix/store/test-system", dir(0o555)],
  ["/nix/store/test-system/sw", symlink("/nix/store/test-system-path")],
  ["/nix/store/test-system-path", dir(0o555)],
  ["/nix/store/test-system-path/bin", dir(0o555)],
  ["/nix/store/test-system-path/bin/true", symlink("/nix/store/test-coreutils/bin/true")],
  ["/nix/store/test-coreutils", dir(0o555)],
  ["/nix/store/test-coreutils/bin", dir(0o555)],
  ["/nix/store/test-coreutils/bin/true", symlink("coreutils")],
  ["/nix/store/test-coreutils/bin/coreutils", file()],
]);
let metadata = new Map(osLayout);
let execUnavailable = false;
fs.lstatSync = (path, ...args) => {
  if (!metadata.has(path)) return lstat(path, ...args);
  const info = metadata.get(path);
  if (info === null) throw new Error("fixture path missing");
  return {
    ...info,
    isDirectory: () => info.kind === "directory",
    isSymbolicLink: () => info.kind === "symlink",
    isFile: () => info.kind === "file",
  };
};
fs.readlinkSync = (path, ...args) =>
  metadata.has(path) ? metadata.get(path).target : readlink(path, ...args);
fs.accessSync = (path, ...args) => {
  if (![editorPath, "/bin/true", "/usr/bin/true"].includes(path)) return access(path, ...args);
  if (execUnavailable) throw new Error("fixture executable unavailable");
};
fs.unlinkSync = (path) => {
  unlink(path);
  onUnlink?.(path);
};
syncBuiltinESMExports();
after(() => {
  Object.assign(fs, {
    lstatSync: lstat,
    readlinkSync: readlink,
    accessSync: access,
    unlinkSync: unlink,
  });
  syncBuiltinESMExports();
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env);
  fs.rmSync(root, { recursive: true, force: true });
});

const { createJiti } = createRequire(import.meta.url)("jiti");
const jiti = () =>
  createJiti(import.meta.url, {
    fsCache: false,
    moduleCache: false,
    alias: { "#src": join(packageRoot, "generated/authority/vendor/src") },
  });
// Separate loader instances, matching Pi's separate extension module graphs.
const load = (path) => jiti().import(join(packageRoot, "generated", path));
const [
  { default: authority, getPermissionsService },
  { default: guard },
  { hardCheckpointReason },
  { fixedRebaseEditor },
  { createServingPolicy },
  { PermissionManager },
  { PermissionResolver },
  { createPermissionForwardingLocation, SUBAGENT_ENV_HINT_KEYS },
  { readForwardedPermissionRequest },
] = await Promise.all([
  load("authority/index.ts"),
  load("extensions/static-safety-guard.ts"),
  load("extensions/lib/hard-checkpoint.ts"),
  load("extensions/lib/git-rebase-editor.ts"),
  load("authority/vendor/src/authority/forwarded-request-server.ts"),
  load("authority/vendor/src/policy/permission-manager.ts"),
  load("authority/vendor/src/policy/permission-resolver.ts"),
  load("authority/vendor/src/authority/permission-forwarding.ts"),
  load("authority/vendor/src/authority/forwarding-io.ts"),
]);
for (const key of SUBAGENT_ENV_HINT_KEYS) delete process.env[key];
const source = "GIT_EDITOR=true git rebase --continue";
const portable = "GIT_EDITOR=/bin/true git rebase --continue";
const bare = "git rebase --continue";
const execution = `GIT_EDITOR=${editorPath} ${bare}`;
const authorizer = "fixture-rebase";
const projectConfig = join(cwd, ".pi/extensions/pi-permission-system/config.json");
const agentConfig = join(agentDir, "agents/editor.md");
const projectAgent = join(cwd, ".pi/agents/editor.md");
const reviewLog = join(configPath, "../logs/pi-permission-system-permission-review.jsonl");
const put = (path, text) => {
  fs.mkdirSync(join(path, ".."), { recursive: true });
  fs.writeFileSync(path, text);
};
const reviewEntries = () =>
  fs.existsSync(reviewLog)
    ? fs
        .readFileSync(reviewLog, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
const writePolicy = ({ bash = {}, permission = {}, yolo = false, audit = false } = {}) =>
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      ...seed,
      permission: {
        ...seed.permission,
        bash: { ...seed.permission.bash, ...bash },
        ...permission,
      },
      permissionReviewLog: audit,
      yoloMode: yolo,
      forwardingTimeoutMs: 5_000,
      authorizerChain: [authorizer],
    }),
  );

let nextId = 0;
async function fixture({
  agent = null,
  order = [authority, guard],
  bash,
  permission,
  yolo,
  audit,
  approve = false,
  onAsk,
  beforeStart,
  useSdkDispatch = false,
  uiAnswer,
  hasUI = Boolean(uiAnswer),
  workspace = cwd,
} = {}) {
  writePolicy({ bash, permission, yolo, audit });
  const id = `rebase-fixture-${nextId++}`;
  beforeStart?.(id);
  const handlers = new Map(),
    signals = new Map(),
    prompts = [],
    uiPrompts = [],
    records = [],
    decisions = [];
  const tools = [{ name: "bash", sourceInfo: { source: "builtin", path: "builtin:bash" } }];
  let activeTools = ["bash"];
  const on = (table, name, hook) => {
    const entries = table.get(name) ?? new Set();
    entries.add(hook);
    table.set(name, entries);
    return () => entries.delete(hook);
  };
  const pi = {
    on: (name, hook) => on(handlers, name, hook),
    events: {
      on: (name, hook) => on(signals, name, hook),
      emit(name, data) {
        for (const hook of signals.get(name) ?? []) hook(data);
      },
    },
    registerCommand() {},
    getAllTools: () => tools,
    getActiveTools: () => activeTools,
    setActiveTools: (names) => {
      activeTools = names;
    },
    appendEntry: (...entry) => records.push(entry),
  };
  const entries = agent
    ? [{ type: "custom", customType: "active_agent", data: { name: agent } }]
    : [];
  const ctx = {
    cwd: workspace,
    hasUI,
    isProjectTrusted: () => true,
    getSystemPrompt: () => "Synthetic fixture.",
    sessionManager: {
      getSessionId: () => id,
      getEntries: () => entries,
      getHeader: () => null,
      getSessionDir: () => root,
      getSessionFile: () => undefined,
    },
    ui: {
      notify() {},
      setStatus() {},
      select: (_, options) => {
        assert.ok(uiAnswer, "fixture must not fall through to an unscripted prompt");
        return uiAnswer(uiPrompts.at(-1), options);
      },
    },
  };
  pi.events.on("permissions:ui_prompt", (prompt) => uiPrompts.push(prompt));
  pi.events.on("permissions:decision", (decision) => decisions.push(decision));
  for (const extension of order) extension(pi);
  const dispatch = async (name, event) => {
    for (const hook of handlers.get(name) ?? []) {
      const result = await hook(event, ctx);
      if (result?.block || result?.systemPrompt) return result;
    }
  };
  await dispatch("session_start", { reason: "startup" });
  if (useSdkDispatch && agent) {
    const acknowledgements = [];
    pi.events.on("pi-alehouse:static-guard:ready", (fact) => acknowledgements.push(fact));
    pi.events.emit("pi-alehouse:static-guard:probe", {
      nonce: "sdk-fixture",
      sessionId: id,
      profile: agent,
    });
    assert.equal(acknowledgements.length, 1, "worker guard bound the real authority principal");
  }
  getPermissionsService(id)?.registerAuthorizer(authorizer, async (details) => {
    prompts.push(details);
    await onAsk?.(details);
    return { kind: uiAnswer ? "defer" : approve ? "allow" : "deny" };
  });
  let callId = 0;
  const received = [];
  const fakeBash = createBashTool(workspace, {
    operations: {
      async exec(command, workdir) {
        received.push({ command, cwd: workdir });
        return 0;
      },
    },
  });
  const call = async (command) => {
    const event = {
      type: "tool_call",
      toolName: "bash",
      toolCallId: `${id}/${callId++}`,
      input: { command },
    };
    let result;
    if (useSdkDispatch) {
      const hooks = [...handlers.get("tool_call")];
      // The parent folds factories into one SDK extension; a worker loads
      // the guard separately. Feed both shapes to pinned SDK dispatch.
      const groups = agent ? [hooks.slice(0, -1), hooks.slice(-1)] : [hooks];
      result = await ExtensionRunner.prototype.emitToolCall.call(
        {
          extensions: groups.map((group) => ({ handlers: new Map([["tool_call", group]]) })),
          createContext: () => ctx,
        },
        event,
      );
      if (!result?.block) await fakeBash.execute(event.toolCallId, event.input);
    } else result = await dispatch("tool_call", event);
    return { result, executed: event.input.command, event };
  };
  return {
    id,
    call,
    dispatch,
    handlers,
    prompts,
    uiPrompts,
    records,
    received,
    decisions,
    emit: pi.events.emit,
    setCwd: (path) => {
      ctx.cwd = path;
    },
    close: () => dispatch("session_shutdown", {}),
  };
}

const bashDecisions = (events) =>
  events.filter((decision) => decision.surface === "bash" || decision.resolution === "gate_error");
const approvalEntries = (rows) =>
  rows.filter((row) =>
    /^permission_request\.(?:approved|auto_approved|session_approved)$/.test(row.event),
  );

function assertPolicyVeto(events, rows, requestId, { agentName, toolCallId }) {
  const decisions = bashDecisions(events);
  assert.equal(decisions.length, 1, "veto emits one terminal Bash decision and no preceding allow");
  const [decision] = decisions;
  if (requestId !== undefined) assert.equal(decision.requestId, requestId);
  assert.equal(decision.result, "deny");
  assert.equal(decision.resolution, "policy_deny");
  assert.equal(decision.agentName, agentName);
  assert.deepEqual(approvalEntries(rows), [], "a veto must not audit a prior approval");
  assert.ok(!rows.some((row) => row.resolution === "gate_error"));
  const blocks = rows.filter((row) => row.event === "permission_request.blocked");
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].resolution, "policy_denied");
  assert.equal(blocks[0].requestId, decision.requestId);
  assert.equal(blocks[0].toolCallId, toolCallId);
  assert.equal(blocks[0].agentName, agentName);
  return decision;
}

test("fixed editor uses trusted OS entry points and refuses unsafe or missing metadata", () => {
  try {
    assert.equal(fixedRebaseEditor(), editorPath, "retain the multicall true entry point");
    metadata.set("/bin/true", file());
    assert.equal(fixedRebaseEditor(), "/bin/true");
    metadata.set("/bin", symlink("usr/bin"));
    metadata.set("/usr/bin/true", file());
    assert.equal(fixedRebaseEditor(), "/bin/true", "merged /usr symlink");
    for (const [path, info] of [
      ["/run/current-system", symlink("/nix/store/test-system", 1000)],
      ["/nix/store", dir(0o775)],
      ["/nix/store", dir(0o1777)],
      ["/nix/store/test-system", dir(0o775)],
      ["/nix/store/test-coreutils/bin/coreutils", file(0o575)],
      ["/nix/store/test-coreutils/bin/coreutils", file(0o4555)],
      ["/nix/store/test-coreutils/bin/true", symlink("true")],
      ["/nix/store/test-coreutils/bin/true", symlink("../../../coreutils")],
      ["/nix/store/test-coreutils/bin/coreutils", null],
    ]) {
      metadata = new Map(osLayout).set(path, info);
      assert.equal(fixedRebaseEditor(), undefined, path);
    }
    metadata = new Map(osLayout);
    execUnavailable = true;
    assert.equal(fixedRebaseEditor(), undefined);
  } finally {
    metadata = new Map(osLayout);
    execUnavailable = false;
  }
});

test("exact request uses ordinary one-time Git approval and the later static guard", async () => {
  for (const agent of [null, "editor"]) {
    for (const approve of [false, true]) {
      const f = await fixture({ agent, approve, bash: { [bare]: "allow", [source]: "allow" } });
      try {
        for (const command of [source, portable]) {
          const { result, executed, event } = await f.call(command);
          assert.equal(result?.block, approve ? undefined : true);
          assert.equal(executed, execution, "normalization changes only the editor value");
          const details = f.prompts.at(-1);
          assert.equal(
            details?.payload.request.value,
            execution,
            "exact execution bytes displayed",
          );
          assert.equal(details.accessIntent.requestedCommand, command);
          assert.equal(details.sessionGrantUnavailable, true);
          assert.equal(details.sessionApproval, undefined);
          assert.equal(
            hardCheckpointReason(details, { name: "bash", arguments: event.input }),
            "high_impact_command",
          );
        }
        assert.equal(f.prompts.length, 2);
        assert.equal(f.records.filter(([name]) => name === "managed-git-rebase-editor").length, 2);
      } finally {
        await f.close();
      }
    }
  }
});

test("a trusted /bin/true request asks once and runs unchanged without a rewrite record", async () => {
  const f = await fixture({ approve: true, useSdkDispatch: true });
  try {
    metadata.set("/bin/true", file());
    const { result, executed } = await f.call(portable);
    assert.equal(result?.block, undefined);
    assert.equal(executed, portable);
    assert.deepEqual(f.received, [{ command: portable, cwd }]);
    assert.equal(f.prompts.length, 1);
    assert.equal(f.prompts[0].payload.request.value, portable);
    assert.equal(f.prompts[0].accessIntent.requestedCommand, portable);
    assert.equal(f.prompts[0].sessionGrantUnavailable, true);
    assert.ok(!f.records.some(([name]) => name === "managed-git-rebase-editor"));
  } finally {
    metadata = new Map(osLayout);
    await f.close();
  }
});

test("denies on all three spellings are final before approval, with or without yolo", async () => {
  for (const yolo of [false, true]) {
    for (const denied of [source, execution, bare]) {
      const f = await fixture({ bash: { [denied]: "deny" }, yolo, approve: true });
      try {
        const { result } = await f.call(source);
        const label = `${denied} (yolo=${yolo})`;
        assert.equal(result?.block, true, label);
        assert.match(result.reason, /declarative Bash deny|policy denies|Denied by policy/i, label);
        assert.ok(!f.decisions.some((decision) => decision.resolution === "gate_error"), label);
        if (!yolo) assert.equal(f.prompts.length, 0, `deny must not ask: ${label}`);
      } finally {
        await f.close();
      }
    }
  }
});

const worktree = join(root, "worktree");
const linked = join(root, "linked 目标");
const gitDir = join(worktree, ".git");
const linkedGitDir = join(gitDir, "worktrees/linked");
fs.mkdirSync(join(gitDir, "objects"), { recursive: true });
fs.mkdirSync(join(gitDir, "refs"));
put(join(gitDir, "HEAD"), "ref: refs/heads/main\n");
put(join(linkedGitDir, "HEAD"), "ref: refs/heads/linked\n");
put(join(linkedGitDir, "commondir"), "../..\n");
put(join(linkedGitDir, "gitdir"), `${join(linked, ".git")}\n`);
put(join(linked, ".git"), `gitdir: ${linkedGitDir}\n`);
const nested = join(worktree, "nested");
fs.mkdirSync(nested);
const allowExternal = { external_directory: { "*": "allow" } };
const targeted = (operand) => `git -C ${operand} rebase --continue`;
const targetedSource = (operand) => `GIT_EDITOR=true ${targeted(operand)}`;
const targetedExecution = (operand) => `GIT_EDITOR=${editorPath} ${targeted(operand)}`;

test("absolute -C retains its target and quoting from different Bash working directories", async () => {
  const git = resolveGit({}) ?? resolveGit({ PI_ALEHOUSE_GIT: env.PI_ALEHOUSE_GIT });
  assert.ok(git, "the read-only fixture needs a supported absolute Git");
  for (const [workspace, target, operand, agent] of [
    [worktree, linked, `'${linked}'`, null],
    [linked, linked, `"${linked}"`, "editor"],
    [linked, worktree, worktree, null],
  ]) {
    const command = targetedSource(operand);
    const actual = targetedExecution(operand);
    const f = await fixture({
      workspace,
      agent,
      bash: { "*": "allow", [command]: "allow", [targeted(operand)]: "allow" },
      permission: allowExternal,
      approve: true,
      useSdkDispatch: true,
    });
    try {
      const { result, event } = await f.call(command);
      assert.equal(result?.block, undefined, result?.reason);
      assert.deepEqual(f.received, [{ command: actual, cwd: workspace }]);
      assert.equal(f.prompts.length, 1, "an inline editor still requires an ordinary ask");
      const [ask] = f.prompts;
      assert.equal(ask.accessIntent.surface, "bash");
      assert.equal(ask.accessIntent.requestedCommand, command);
      assert.equal(ask.payload.request.value, actual);
      assert.equal(ask.sessionGrantUnavailable, true);
      assert.equal(
        hardCheckpointReason(ask, { name: "bash", arguments: event.input }),
        "high_impact_command",
      );

      const [observed] = f.received;
      const path = /^GIT_EDITOR=\S+ git -C (.+) rebase --continue$/.exec(observed.command)?.[1];
      assert.ok(path);
      const literal = path.startsWith("'") || path.startsWith('"') ? path.slice(1, -1) : path;
      const query = (...options) =>
        execFileSync(git, [...options, "rev-parse", "--show-toplevel"], {
          cwd: observed.cwd,
          encoding: "utf8",
          timeout: 5_000,
          env: {
            PATH: "/dev/null",
            HOME: root,
            XDG_CONFIG_HOME: root,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_OPTIONAL_LOCKS: "0",
            GIT_TERMINAL_PROMPT: "0",
          },
        }).trimEnd();
      assert.equal(query(), workspace);
      assert.equal(query("-C", literal), target);
    } finally {
      await f.close();
    }
  }
});

test("absolute -C honors ordinary Bash and target read/write denies even with yolo", async () => {
  const command = targetedSource(worktree);
  for (const denied of [command, targetedExecution(worktree), targeted(worktree), bare]) {
    const f = await fixture({
      bash: { "*": "allow", [denied]: "deny" },
      permission: allowExternal,
      yolo: true,
      useSdkDispatch: true,
    });
    try {
      const { result } = await f.call(command);
      assert.equal(result?.block, true, denied);
      assert.match(result.reason, /declarative Bash deny|policy denies|Denied by policy/i, denied);
      assert.deepEqual(f.received, [], denied);
    } finally {
      await f.close();
    }
  }
  for (const surface of [
    "path_read",
    "path_write",
    "external_directory_read",
    "external_directory_write",
  ]) {
    const f = await fixture({
      bash: { "*": "allow" },
      permission: {
        ...allowExternal,
        [surface]: { [worktree]: { action: "deny", reason: `fixture ${surface} deny` } },
      },
      yolo: true,
      useSdkDispatch: true,
    });
    try {
      const { result } = await f.call(command);
      assert.equal(result?.block, true, surface);
      assert.match(result.reason, new RegExp(`fixture ${surface} deny`));
      assert.deepEqual(f.received, [], surface);
    } finally {
      await f.close();
    }
  }
});

test("a deny added during the first -C target ask stops the remaining permission prompts", async () => {
  const command = targetedSource(worktree);
  const permission = {
    ...allowExternal,
    path_read: { [worktree]: "ask" },
    path_write: { [worktree]: "ask" },
  };
  const denied = "worktree read policy changed while approval was pending";
  let changePolicy = false;
  const f = await fixture({
    permission,
    audit: true,
    useSdkDispatch: true,
    async uiAnswer(prompt, options) {
      assert.ok(options.includes("Yes"));
      if (changePolicy && prompt.request.surface === "path_read")
        writePolicy({
          permission: {
            ...permission,
            path_read: { [worktree]: { action: "deny", reason: denied } },
          },
          audit: true,
        });
      return "Yes";
    },
  });
  const surfaces = () => f.uiPrompts.map(({ request }) => request.surface);
  try {
    const allowed = await f.call(command);
    assert.equal(allowed.result?.block, undefined, allowed.result?.reason);
    assert.deepEqual(surfaces(), ["path_read", "path_write", "bash"]);

    changePolicy = true;
    const reviewOffset = reviewEntries().length;
    const veto = await f.call(command);
    assert.equal(veto.result?.block, true);
    assert.ok(veto.result.reason.includes(denied), veto.result.reason);
    assert.deepEqual(surfaces().slice(3), ["path_read"]);
    assert.deepEqual(f.received, [{ command: targetedExecution(worktree), cwd }]);
    const { requestId } = f.uiPrompts.at(-1);
    const rows = reviewEntries().slice(reviewOffset);
    assert.deepEqual(
      rows.filter((row) => row.event === "permission_request.waiting").map((row) => row.requestId),
      [requestId],
    );
    assert.deepEqual(
      approvalEntries(rows).filter((row) => row.requestId === requestId),
      [],
      "the stale path answer is not an approval (independent checks may already have allowed)",
    );
    assert.ok(!rows.some((row) => row.resolution === "gate_error"));
  } finally {
    await f.close();
  }
});

test("a static deny of only the substituted editor wins over a later Bash ask before any -C prompt", async () => {
  const command = targetedSource(worktree);
  const actual = targetedExecution(worktree);
  const f = await fixture({
    bash: { [actual]: "deny", [`GIT_EDITOR=* ${targeted(worktree)}`]: "ask" },
    permission: { ...allowExternal, path_read: { [worktree]: "ask" } },
    approve: true,
    audit: true,
    useSdkDispatch: true,
  });
  try {
    const manager = new PermissionManager({ globalConfigPath: configPath });
    assert.equal(manager.checkGitBashRestriction(actual)?.state, "ask");
    const reviewOffset = reviewEntries().length;
    const { result, event } = await f.call(command);
    assert.equal(result?.block, true);
    assert.match(result.reason, /declarative Bash deny after literal normalization/i);
    assert.deepEqual(f.prompts, []);
    assert.deepEqual(f.uiPrompts, []);
    assert.deepEqual(f.received, []);
    assertPolicyVeto(f.decisions, reviewEntries().slice(reviewOffset), undefined, {
      agentName: null,
      toolCallId: event.toolCallId,
    });
    assert.ok(
      !reviewEntries()
        .slice(reviewOffset)
        .some((row) => row.event === "permission_request.waiting"),
    );
  } finally {
    await f.close();
  }
});

test("absolute -C recomputes external access after the tool context cwd changes", async () => {
  const command = targetedSource(worktree);
  const f = await fixture({
    workspace: worktree,
    permission: {
      ...allowExternal,
      external_directory_write: {
        [worktree]: { action: "deny", reason: "worktree is now external" },
      },
    },
    yolo: true,
    useSdkDispatch: true,
  });
  try {
    const internal = await f.call(command);
    assert.equal(internal.result?.block, undefined, internal.result?.reason);
    f.setCwd(linked);
    const external = await f.call(command);
    assert.equal(external.result?.block, true);
    assert.match(external.result.reason, /worktree is now external/);
    assert.deepEqual(f.received, [{ command: targetedExecution(worktree), cwd: worktree }]);
  } finally {
    await f.close();
  }
});

test("absolute -C does not exempt out-of-contract shapes or non-worktree targets", async () => {
  const command = targetedSource(worktree);
  const f = await fixture({
    bash: { "*": "allow" },
    permission: allowExternal,
    yolo: true,
    useSdkDispatch: true,
  });
  try {
    assert.equal((await f.call(command)).result?.block, undefined, "ordinary yolo control");
    for (const invalid of [
      ...[
        "worktree",
        "'$WORKTREE'",
        '"$WORKTREE"',
        `"${root}/\\worktree"`,
        `${root}/work*`,
        `${root}//worktree`,
        `${root}/./worktree`,
        `${nested}/..`,
        `${worktree}/`,
      ].map(targetedSource),
      ` ${command}`,
      `${command} `,
      `${command} --verbose`,
      `${command} >output`,
      `${command}; true`,
      `env ${command}`,
      `GIT_EDITOR=true git -C ${worktree} -C ${worktree} rebase --continue`,
      `GIT_EDITOR=true git -c core.editor=true -C ${worktree} rebase --continue`,
    ]) {
      const { result, executed } = await f.call(invalid);
      assert.equal(result?.block, true, invalid);
      assert.equal(executed, invalid, `no editor substitution: ${invalid}`);
    }
    for (const path of [nested, join(root, "missing")])
      assert.equal((await f.call(targetedSource(path))).result?.block, true, path);
    assert.deepEqual(f.received, [{ command: targetedExecution(worktree), cwd }]);
  } finally {
    await f.close();
  }
});

test("guarded normalization never covers variants even under yolo", async () => {
  const f = await fixture({ yolo: true });
  try {
    assert.equal(
      (await f.call(source)).result?.block,
      undefined,
      "configured yolo is still ordinary",
    );
    for (const command of [
      execution,
      ` ${source}`,
      `${source} `,
      `${source}\n`,
      `${source} # comment`,
      `\t${source}`,
      'GIT_EDITOR="true" git rebase --continue',
      "GIT_EDITOR=: git rebase --continue",
      `LC_ALL=C ${source}`,
      "GIT_EDITOR=true GIT_SEQUENCE_EDITOR=true git rebase --continue",
      "GIT_EDITOR=true git -C . rebase --continue",
      "GIT_EDITOR=true git rebase --cont",
      "GIT_EDITOR=true git rebase --continue --verbose",
      "GIT_EDITOR=true git rebase --continue --",
      `env ${source}`,
      `cd . && ${source}`,
      `${source}; true`,
      `(${source})`,
      `${source} | true`,
      `${source} >output`,
      `echo $(${source})`,
      "GIT_EDITOR=true git rebase -i --autosquash HEAD~3",
      "GIT_SEQUENCE_EDITOR=true git rebase -i --autosquash HEAD~3",
    ]) {
      const { result, executed } = await f.call(command);
      assert.equal(executed, command, `no normalization: ${command}`);
      assert.equal(result?.block, true, command);
    }
    assert.equal(f.prompts.length, 0);
  } finally {
    await f.close();
  }
});

test("standalone and reordered guard do not grant the exception; missing editor never prompts", async () => {
  for (const order of [[guard], [guard, authority]]) {
    const f = await fixture({ order, approve: true });
    try {
      for (const command of [source, portable, execution]) {
        const { result, executed } = await f.call(command);
        assert.equal(result?.block, true);
        assert.equal(executed, command);
      }
      assert.equal(f.prompts.length, 0);
    } finally {
      await f.close();
    }
  }
  const f = await fixture({ approve: true });
  try {
    execUnavailable = true;
    const { result, executed } = await f.call(source);
    assert.match(result?.reason ?? "", /No trusted fixed Git rebase editor/);
    assert.equal(executed, source);
    assert.equal(f.prompts.length, 0);
  } finally {
    execUnavailable = false;
    await f.close();
  }
});

test("the guard requires the actual allow callback and freshly bound execution bytes", async () => {
  const f = await fixture({ yolo: true });
  try {
    const ordinaryOrder = [...f.handlers.get("tool_call")];
    const staticGuard = ordinaryOrder.at(-1);
    const authorityGate = ordinaryOrder.at(-2);
    f.handlers.set("tool_call", [...ordinaryOrder.slice(0, -2), staticGuard, authorityGate]);
    const premature = await f.call(source);
    assert.equal(premature.executed, execution, "normalizer ran but gate did not yet admit it");
    assert.equal(premature.result?.block, true);

    for (const interfere of [
      (event) => {
        event.input = { ...event.input };
      },
      (event) => {
        event.input.command = "git status";
      },
      () => {
        execUnavailable = true;
      },
    ]) {
      f.handlers.set("tool_call", [...ordinaryOrder.slice(0, -1), interfere, staticGuard]);
      assert.equal((await f.call(source)).result?.block, true);
    }
  } finally {
    execUnavailable = false;
    await f.close();
  }
});

test("new exact denies during approval block all spellings in every admitted scope, without a second ask", async () => {
  const originalAgent = fs.readFileSync(agentConfig, "utf8");
  const yaml = (pattern) =>
    `---\npermission:\n  bash:\n    ${JSON.stringify(pattern)}: deny\n---\n`;
  const json = (pattern) => JSON.stringify({ permission: { bash: { [pattern]: "deny" } } });
  const scopes = [
    [configPath, (pattern) => writePolicy({ audit: true, bash: { [pattern]: "deny" } })],
    [projectConfig, (pattern) => put(projectConfig, json(pattern))],
    [agentConfig, (pattern) => put(agentConfig, yaml(pattern))],
    [projectAgent, (pattern) => put(projectAgent, yaml(pattern))],
    // The upstream parser starts looking for the closing delimiter at offset
    // 4, so it ignores the second line rather than treating it as the close.
    [projectAgent, (pattern) => put(projectAgent, `---\n${yaml(pattern)}`), [source]],
  ];
  for (const [path, mutate, patterns = [source, execution, bare]] of scopes) {
    for (const pattern of patterns) {
      const asked = Promise.withResolvers();
      const answer = Promise.withResolvers();
      const stamp = new Date("2024-01-01T00:00:00Z");
      const f = await fixture({
        agent: "editor",
        approve: true,
        audit: true,
        useSdkDispatch: true,
        beforeStart: () => {
          if (!fs.existsSync(path)) put(path, path.endsWith(".md") ? "No frontmatter\n" : "{}\n");
          fs.utimesSync(path, stamp, stamp);
        },
        onAsk: () => {
          asked.resolve();
          return answer.promise;
        },
      });
      const offset = reviewEntries().length;
      const pending = f.call(source);
      try {
        await Promise.race([asked.promise, pending.then(() => assert.fail("did not reach ask"))]);
        mutate(pattern);
        fs.utimesSync(path, stamp, stamp); // Must not rely on pre-approval mtime caches.
        answer.resolve();
        const { result, event } = await pending;
        assert.equal(result?.block, true, `${path}: ${pattern}`);
        assert.match(result.reason, /Current Bash policy denies/);
        assert.deepEqual(f.received, []);
        assert.equal(f.prompts.length, 1);
        const [{ requestId }] = f.prompts;
        const rows = reviewEntries().slice(offset);
        assert.ok(
          rows.some(
            (row) => row.event === "permission_request.waiting" && row.requestId === requestId,
          ),
        );
        assertPolicyVeto(f.decisions, rows, requestId, {
          agentName: "editor",
          toolCallId: event.toolCallId,
        });
      } finally {
        answer.resolve();
        await pending.catch(() => {});
        await f.close();
        if (path === agentConfig) put(path, originalAgent);
        else if (path !== configPath) fs.rmSync(path, { force: true });
      }
    }
  }
});

test("unverifiable project or agent policy blocks before reaching the authorizer", async () => {
  const cases = [
    [projectConfig, () => put(projectConfig, `${" ".repeat(1024 * 1024)}{}`)],
    // Valid JSONC after a forgiving decode, but not a verifiable UTF-8 source.
    [
      projectConfig,
      () => put(projectConfig, Buffer.concat([Buffer.from("{} // "), Buffer.from([0xff])])),
    ],
    [projectAgent, () => put(projectAgent, "---\npermission:\n  bash:\n")],
    [projectAgent, () => put(projectAgent, "---\npermission:\n  bash:\n---x\n")],
  ];
  for (const [path, write] of cases) {
    const f = await fixture({
      agent: "editor",
      approve: true,
      audit: true,
      useSdkDispatch: true,
      beforeStart: write,
    });
    try {
      const offset = reviewEntries().length;
      const { result, event } = await f.call(source);
      assert.equal(result?.block, true);
      assert.match(result.reason, /Cannot verify the current Bash policies/);
      assert.equal(f.prompts.length, 0, "a pre-existing failure never asks for approval");
      assert.deepEqual(f.received, []);
      const rows = reviewEntries().slice(offset);
      assert.ok(!rows.some((row) => row.event === "permission_request.waiting"));
      assertPolicyVeto(f.decisions, rows, undefined, {
        agentName: "editor",
        toolCallId: event.toolCallId,
      });
    } finally {
      await f.close();
      fs.rmSync(path, { force: true });
    }
  }
});

test("approval is not repeated when fresh policy adds only an ask or cannot be verified", async () => {
  fs.mkdirSync(join(projectConfig, ".."), { recursive: true });
  for (const [change, blocked] of [
    [() => writePolicy({ bash: { [execution]: "ask" } }), false],
    [() => fs.writeFileSync(configPath, "{"), true],
    [() => fs.rmSync(configPath), true],
    [() => fs.writeFileSync(projectConfig, " ".repeat(1024 * 1024 + 1)), true],
    [() => fs.symlinkSync(join(cwd, "missing-policy.json"), projectConfig), true],
    [() => fs.mkdirSync(projectConfig), true],
  ]) {
    const f = await fixture({ approve: true, onAsk: change });
    try {
      const { result } = await f.call(source);
      assert.equal(result?.block === true, blocked);
      if (blocked) assert.match(result.reason, /Cannot verify the current Bash policies/);
      assert.equal(f.prompts.length, 1);
    } finally {
      await f.close();
      fs.rmSync(projectConfig, { force: true, recursive: true });
    }
  }
});

for (const yolo of [false, true])
  test(`final guard emits one Bash outcome for parent and worker (yolo=${yolo})`, async () => {
    for (const agent of [null, "editor"]) {
      const f = await fixture({ agent, approve: true, audit: true, useSdkDispatch: true, yolo });
      try {
        let reviewOffset = reviewEntries().length;
        let decisionOffset = f.decisions.length;
        const decisions = () => f.decisions.slice(decisionOffset);
        const rows = () => reviewEntries().slice(reviewOffset);
        const beforeGuard = [];
        let lateDeny = false;
        const interpose = () => {
          beforeGuard.push({
            decisions: bashDecisions(decisions()),
            approvals: approvalEntries(rows()),
          });
          // The real gate already accepted the answer. Only the separate static
          // guard can see this newly installed policy before fake Bash runs.
          if (lateDeny) writePolicy({ audit: true, yolo, bash: { [execution]: "deny" } });
        };
        const hooks = [...f.handlers.get("tool_call")];
        f.handlers.set("tool_call", [...hooks.slice(0, -1), interpose, hooks.at(-1)]);

        assert.equal((await f.call(source)).result?.block, undefined);
        assert.deepEqual(f.received, [{ command: execution, cwd }]);
        const allowed = bashDecisions(decisions());
        assert.equal(allowed.length, 1, "a successful final guard reports one allow");
        const [decision] = allowed;
        assert.equal(decision.result, "allow");
        if (!yolo) assert.equal(decision.requestId, f.prompts[0].requestId);
        assert.deepEqual(
          approvalEntries(rows()).map(({ event, requestId }) => ({ event, requestId })),
          [
            {
              event: yolo ? "permission_request.auto_approved" : "permission_request.approved",
              requestId: decision.requestId,
            },
          ],
        );

        lateDeny = true;
        reviewOffset = reviewEntries().length;
        decisionOffset = f.decisions.length;
        const { result, event } = await f.call(source);
        assert.equal(result?.block, true);
        assert.match(result.reason, /Current Bash policy denies/);
        assert.equal(f.received.length, 1, "no execution after final deny");
        assert.equal(f.prompts.length, yolo ? 0 : 2);
        assertPolicyVeto(decisions(), rows(), f.prompts[1]?.requestId, {
          agentName: agent,
          toolCallId: event.toolCallId,
        });
        assert.deepEqual(
          beforeGuard,
          [
            { decisions: [], approvals: [] },
            { decisions: [], approvals: [] },
          ],
          "even a successful Bash gate must leave terminal reporting to the final guard",
        );
      } finally {
        await f.close();
      }
    }
  });

test("worker sends exact rebase facts to the serving parent and applies the response before fake Bash", async () => {
  const forwardingDir = join(agentDir, "sessions/permission-forwarding");
  const parentWorkspace = join(root, "serving-workspace");
  const parentPolicy = join(parentWorkspace, ".pi/extensions/pi-permission-system/config.json");
  fs.mkdirSync(parentWorkspace);
  const requests = [];
  const denyPolicy = (path) =>
    put(path, JSON.stringify({ permission: { bash: { [execution]: "deny" } } }));
  const servedOutcomes = (rows) =>
    rows.filter((row) => /^forwarded_permission\.(?:approved|denied)$/.test(row.event));
  let childId;
  let denyWhileApproving;
  const parent = await fixture({
    hasUI: true, // Enables the real inbox; a synthetic authorizer answers every ask.
    workspace: parentWorkspace,
    approve: true,
    audit: true,
    onAsk: (details) => {
      requests.push(
        readForwardedPermissionRequest(
          null,
          join(location.requestsDir, `${details.requestId}.json`),
        ),
      );
      if (denyWhileApproving) denyPolicy(denyWhileApproving);
    },
  });
  const location = createPermissionForwardingLocation(forwardingDir, parent.id);
  const parentDecisions = (requestId) =>
    parent.decisions.filter((decision) => decision.requestId === requestId);
  const beforeGuard = [];
  let denyAtFinalGuard;
  let child;
  try {
    child = await fixture({
      agent: "editor",
      audit: true,
      useSdkDispatch: true,
      beforeStart: (sessionId) => {
        childId = sessionId;
        parent.emit("subagents:child:session-created", { sessionId, parentSessionId: parent.id });
      },
    });
    const hooks = [...child.handlers.get("tool_call")];
    const checkpoint = () => {
      const { requestId } = parent.prompts.at(-1);
      const rows = reviewEntries().filter((row) => row.requestId === requestId);
      beforeGuard.push({
        requestId,
        wireApproved: rows.find((row) => row.event === "forwarded_permission.response_received")
          ?.approved,
        parentDecisions: parentDecisions(requestId),
        workerDecisions: child.decisions.filter((decision) => decision.requestId === requestId),
        reviews: [...approvalEntries(rows), ...servedOutcomes(rows)],
      });
      if (denyAtFinalGuard) denyPolicy(denyAtFinalGuard);
    };
    child.handlers.set("tool_call", [...hooks.slice(0, -1), checkpoint, hooks.at(-1)]);
    const { result } = await child.call(source);
    assert.equal(result?.block, undefined);
    assert.deepEqual(child.received, [{ command: execution, cwd }]);
    assert.equal(parent.prompts.length, 1);
    const [prompt] = parent.prompts;
    assert.deepEqual(prompt.forwarding, {
      requesterAgentName: "editor",
      requesterSessionId: child.id,
    });
    assert.equal(prompt.agentName, "editor");
    assert.equal(
      prompt.payload.request.value,
      execution,
      "the parent sees the exact execution text",
    );
    assert.equal(prompt.sessionGrantUnavailable, true);
    assert.equal(prompt.sessionApproval, undefined);
    assert.equal(requests.length, 1);
    const [request] = requests;
    assert.ok(request, "the request on disk survives the production wire reader");
    assert.equal(request.id, prompt.requestId);
    assert.equal(request.targetSessionId, parent.id);
    assert.deepEqual(request.accessIntent.principal, { agentName: "editor", sessionId: child.id });
    assert.equal(request.accessIntent.requestedCommand, source);
    assert.deepEqual(request.accessIntent.matchValues, [execution]);
    assert.equal(request.accessIntent.staticAllowExclusion.rule, "inline-environment");
    assert.equal(request.sessionApproval, undefined);
    assert.deepEqual(
      bashDecisions(child.decisions).map(({ requestId, result }) => ({ requestId, result })),
      [{ requestId: request.id, result: "allow" }],
    );
    assert.deepEqual(
      parentDecisions(request.id).map(({ result }) => result),
      ["allow"],
    );
    const successRows = reviewEntries().filter((row) => row.requestId === request.id);
    assert.deepEqual(
      servedOutcomes(successRows).map(({ event }) => event),
      ["forwarded_permission.approved"],
    );

    const cases = [
      { denyPath: parentPolicy, atFinalGuard: false },
      { denyPath: projectConfig, atFinalGuard: false },
      { denyPath: projectConfig, atFinalGuard: true },
      { denyPath: parentPolicy, atFinalGuard: true },
    ];
    // Separate project scopes isolate a serving veto from a worker veto,
    // including a deny only the serving parent can see after the wire reply.
    for (const [index, { denyPath, atFinalGuard }] of cases.entries()) {
      denyWhileApproving = atFinalGuard ? undefined : denyPath;
      denyAtFinalGuard = atFinalGuard ? denyPath : undefined;
      const reviewOffset = reviewEntries().length;
      const decisionOffset = child.decisions.length;
      const { result: veto, event } = await child.call(source);
      assert.equal(veto?.block, true);
      assert.match(veto.reason, /Current Bash policy denies/);
      assert.equal(parent.prompts.length, index + 2, "the same call must go to the parent again");
      assert.equal(child.prompts.length, 0, "a relaying worker does not answer its own ask");
      assert.equal(child.received.length, 1, "no vetoed call may reach fake Bash");
      const { requestId } = parent.prompts.at(-1);
      const rows = reviewEntries().slice(reviewOffset);
      const response = rows.find(
        (row) =>
          row.event === "forwarded_permission.response_received" && row.requestId === requestId,
      );
      assert.equal(
        response?.approved,
        atFinalGuard || denyPath === projectConfig,
        "real parent wire answer",
      );
      const decision = assertPolicyVeto(
        child.decisions.slice(decisionOffset),
        rows.filter(
          (row) => row.toolCallId === event.toolCallId || row.resolution === "gate_error",
        ),
        requestId,
        { agentName: "editor", toolCallId: event.toolCallId },
      );
      assert.equal(decision.origin, "fail-closed", "do not attribute the veto to the stale ask");
      assert.equal(decision.matchedPattern, null, "a fresh veto did not reuse the ask's pattern");
      assert.deepEqual(
        parentDecisions(requestId).map(({ result, resolution, origin, matchedPattern }) => ({
          result,
          resolution,
          origin,
          matchedPattern,
        })),
        [
          {
            result: "deny",
            resolution: "policy_deny",
            origin: "fail-closed",
            matchedPattern: null,
          },
        ],
      );
      const linkedRows = rows.filter((row) => row.requestId === requestId);
      assert.deepEqual(
        approvalEntries(linkedRows),
        [],
        "neither side audits a provisional approval",
      );
      assert.deepEqual(
        servedOutcomes(linkedRows).map(({ event }) => event),
        ["forwarded_permission.denied"],
      );
      const parentBlocks = linkedRows.filter(
        (row) => row.event === "permission_request.blocked" && row.toolCallId !== event.toolCallId,
      );
      assert.deepEqual(
        parentBlocks.map(({ resolution }) => resolution),
        ["policy_denied"],
      );
      fs.rmSync(denyPath);
    }
    assert.deepEqual(
      beforeGuard,
      [0, ...cases.flatMap(({ atFinalGuard }, index) => (atFinalGuard ? [index + 1] : []))].map(
        (index) => ({
          requestId: parent.prompts[index].requestId,
          wireApproved: true,
          parentDecisions: [],
          workerDecisions: [],
          reviews: [],
        }),
      ),
      "a positive wire response is provisional for both sides until the worker's final guard",
    );
  } finally {
    try {
      await child?.close();
    } finally {
      if (childId) parent.emit("subagents:child:disposed", { sessionId: childId });
      await parent.close();
      fs.rmSync(parentPolicy, { force: true });
      fs.rmSync(projectConfig, { force: true });
    }
  }
});

test("serving parent denies the -C target write even when only the worker's Bash ask is forwarded", async () => {
  const parentWorkspace = join(root, "serving-target-policy");
  const parentPolicy = join(parentWorkspace, ".pi/extensions/pi-permission-system/config.json");
  const permission = { ...allowExternal, path: { "*": "allow" } };
  put(parentPolicy, "{}");
  const parent = await fixture({
    workspace: parentWorkspace,
    permission,
    hasUI: true,
    approve: true,
    audit: true,
  });
  let child;
  let childId;
  try {
    child = await fixture({
      agent: "editor",
      permission,
      audit: true,
      useSdkDispatch: true,
      beforeStart(sessionId) {
        childId = sessionId;
        parent.emit("subagents:child:session-created", { sessionId, parentSessionId: parent.id });
      },
    });
    const command = targetedSource(worktree);
    const allowed = await child.call(command);
    assert.equal(allowed.result?.block, undefined, allowed.result?.reason);
    assert.deepEqual(
      parent.prompts.map(({ accessIntent }) => accessIntent.surface),
      ["bash"],
      "the worker's target read/write checks are locally allowed",
    );
    assert.equal(parent.prompts[0].payload.request.value, targetedExecution(worktree));

    put(parentPolicy, JSON.stringify({ permission: { path_write: { [worktree]: "deny" } } }));
    const reviewOffset = reviewEntries().length;
    const denied = await child.call(command);
    assert.equal(denied.result?.block, true);
    assert.match(denied.result.reason, /path_write.*den/i);
    assert.equal(parent.prompts.length, 1, "the parent's policy veto precedes its authorizer");
    assert.deepEqual(child.prompts, []);
    assert.deepEqual(child.received, [{ command: targetedExecution(worktree), cwd }]);
    const responses = reviewEntries()
      .slice(reviewOffset)
      .filter(({ event }) => event === "forwarded_permission.response_received");
    assert.deepEqual(
      responses.map(({ approved }) => approved),
      [false],
    );
  } finally {
    try {
      await child?.close();
    } finally {
      if (childId) parent.emit("subagents:child:disposed", { sessionId: childId });
      await parent.close();
    }
  }
});

test("a forwarded -C path answer is provisional until the worker rechecks the serving policy", async () => {
  const parentWorkspace = join(root, "serving-path-race");
  const parentPolicy = join(parentWorkspace, ".pi/extensions/pi-permission-system/config.json");
  const permission = { ...allowExternal, path_read: { [worktree]: "ask" } };
  const reason = "serving read policy changed after the wire response";
  put(parentPolicy, "{}");
  const parent = await fixture({
    workspace: parentWorkspace,
    permission,
    audit: true,
    async uiAnswer() {
      return "Yes";
    },
  });
  const location = createPermissionForwardingLocation(
    join(agentDir, "sessions/permission-forwarding"),
    parent.id,
  );
  let child;
  let childId;
  try {
    child = await fixture({
      agent: "editor",
      permission,
      audit: true,
      useSdkDispatch: true,
      beforeStart(sessionId) {
        childId = sessionId;
        parent.emit("subagents:child:session-created", { sessionId, parentSessionId: parent.id });
      },
    });
    const reviewsFor = (id) => reviewEntries().filter((row) => row.requestId === id);
    const decisionsFor = (f, id) => f.decisions.filter((decision) => decision.requestId === id);
    const servedOutcomes = (rows) =>
      rows.filter((row) => /^forwarded_permission\.(?:approved|denied)$/.test(row.event));
    let beforeRecheck;
    onUnlink = (path) => {
      const id = parent.uiPrompts[0]?.requestId;
      if (!id || path !== join(location.responsesDir, `${id}.json`)) return;
      onUnlink = undefined;
      // The worker has read and logged the real wire reply and unlinked the
      // response. Inject before the relay returns to the permission prompter.
      const rows = reviewsFor(id);
      beforeRecheck = {
        wire: rows.find((row) => row.event === "forwarded_permission.response_received")?.approved,
        parent: decisionsFor(parent, id),
        worker: decisionsFor(child, id),
        reviews: [...approvalEntries(rows), ...servedOutcomes(rows)],
      };
      put(
        parentPolicy,
        JSON.stringify({ permission: { path_read: { [worktree]: { action: "deny", reason } } } }),
      );
    };
    const veto = await child.call(targetedSource(worktree));
    assert.equal(veto.result?.block, true);
    assert.ok(veto.result.reason.includes(reason), veto.result.reason);
    assert.deepEqual(child.received, []);
    assert.deepEqual(
      parent.uiPrompts.map(({ request }) => request.surface),
      ["path_read"],
    );
    assert.deepEqual(
      parent.prompts.map(({ accessIntent }) => accessIntent.surface),
      ["path_read"],
    );
    assert.deepEqual(child.uiPrompts, []);
    assert.deepEqual(child.prompts, []);
    assert.deepEqual(beforeRecheck, { wire: true, parent: [], worker: [], reviews: [] });
    const { requestId, surface: displaySurface } = parent.uiPrompts[0];
    // The serving event joins to its prompt's display surface (the Bash
    // tool), while the worker reports the directional permission surface.
    assert.equal(displaySurface, "bash");
    for (const [side, expectedSurface] of [
      [parent, displaySurface],
      [child, "path_read"],
    ]) {
      assert.deepEqual(
        decisionsFor(side, requestId).map(({ surface, result, resolution }) => ({
          surface,
          result,
          resolution,
        })),
        [{ surface: expectedSurface, result: "deny", resolution: "policy_deny" }],
      );
    }
    const rows = reviewsFor(requestId);
    assert.deepEqual(approvalEntries(rows), []);
    assert.deepEqual(
      servedOutcomes(rows).map(({ event }) => event),
      ["forwarded_permission.denied"],
    );
  } finally {
    onUnlink = undefined;
    try {
      await child?.close();
    } finally {
      if (childId) parent.emit("subagents:child:disposed", { sessionId: childId });
      await parent.close();
    }
  }
});

test("Bash tool guidance advertises the exact editor spellings only when Bash is visible", async () => {
  const f = await fixture();
  try {
    for (const hiddenTools of [[], ["bash"]]) {
      const result = await f.dispatch("before_agent_start", {
        systemPrompt: "Fixture instructions.",
        systemPromptOptions: { hiddenTools, toolSnippets: { bash: "Run Bash" } },
      });
      for (const command of [source, targetedSource("/absolute/worktree")])
        assert.equal(result.systemPrompt.includes(command), hiddenTools.length === 0);
    }
  } finally {
    await f.close();
  }
});

test("serving parent excludes existing grants and honors restrictions on all three spellings", async () => {
  const grant = {
    surface: "bash",
    pattern: "*",
    action: "allow",
    layer: "session",
    origin: "session",
  };
  const intent = {
    surface: "bash",
    matchValues: [execution],
    requestedCommand: source,
    principal: { agentName: "editor" },
  };
  for (const denied of [null, source, execution, bare]) {
    writePolicy(denied ? { bash: { [denied]: "deny" } } : undefined);
    const manager = new PermissionManager({
      globalConfigPath: configPath,
      agentsDir: join(agentDir, "agents"),
    });
    const check = await createServingPolicy(
      new PermissionResolver(manager, { getRuleset: () => [grant] }),
    ).resolve(intent);
    assert.equal(check.state, denied ? "deny" : "ask", denied);
    assert.equal(check.staticAllowExclusion?.rule, "inline-environment");
  }
});
