import { accessSync, constants, lstatSync, readlinkSync } from "node:fs";
import { parseKeepRebaseMessage } from "./git-invocation.ts";

// Fixed OS entry points only. Keep the entry-point spelling because a
// multicall binary (NixOS coreutils, for example) dispatches by argv[0].
const editors = ["/bin/true", "/usr/bin/true", "/run/current-system/sw/bin/true"];

function protectedDirectory(path: string, mode: number): boolean {
  // Nix's root-owned, sticky store can be group-writable. Sticky semantics
  // protect existing root-owned entries; newly planted non-root entries fail
  // the owner check below. Do not extend this to arbitrary sticky directories.
  return !(mode & 0o022) || (path === "/nix/store" && (mode & 0o1002) === 0o1000);
}

function trustedEditor(path: string): boolean {
  try {
    const root = lstatSync("/");
    if (!root.isDirectory() || root.uid !== 0 || !protectedDirectory("/", root.mode)) return false;
    let directory = "";
    let pending = path.slice(1).split("/");
    let links = 0;
    // Walk both lexical and target chains; checking only realpath can hide an
    // intermediate link through a directory replaceable by another user.
    for (let steps = 0; pending.length && steps < 256; steps++) {
      const part = pending.shift()!;
      if (!part || part === "." || part === "..") return false;
      const current = `${directory}/${part}`;
      const info = lstatSync(current);
      if (info.uid !== 0) return false;
      if (info.isSymbolicLink()) {
        if (++links > 32) return false;
        const target = readlinkSync(current);
        if (target.startsWith("/")) directory = "";
        pending = [...(target.startsWith("/") ? target.slice(1) : target).split("/"), ...pending];
      } else if (pending.length) {
        if (!info.isDirectory() || !protectedDirectory(current, info.mode)) return false;
        directory = current;
      } else {
        if (!info.isFile() || info.mode & 0o6022) return false;
        accessSync(path, constants.X_OK);
        return true;
      }
    }
  } catch {
    // Missing files, inconclusive metadata or non-executable candidates cannot
    // participate. In particular there is no PATH or shell-builtin fallback.
  }
  return false;
}

export function fixedRebaseEditor(): string | undefined {
  if (process.platform === "linux") return editors.find(trustedEditor);
}

type Call = { input: Record<string, unknown> };
type PolicyRecheck = (source: string, execution: string, includeTarget: boolean) => string | true;
type Plan = {
  input: Call["input"];
  source: string;
  command: string;
  editor: string;
  approval?: { check: () => string | true; finish: (result: string | true) => void };
};
// The child SDK loads authority and guard as separate extensions (separate
// module caches). Share only ephemeral plans keyed by SDK event identity.
const planKey = Symbol.for("pi-alehouse:git-rebase-editor-plans:v1");
const globals = globalThis as Record<symbol, unknown>;
if (globals[planKey] === undefined)
  Object.defineProperty(globals, planKey, { value: new WeakMap<object, Plan>() });
const plans = globals[planKey];
if (!(plans instanceof WeakMap)) throw new Error("Git rebase editor plan registry unavailable.");
const prepared: WeakMap<object, Plan> = plans;

const guardKey = Symbol.for("pi-alehouse:git-rebase-editor-guards:v1");
if (globals[guardKey] === undefined)
  Object.defineProperty(globals, guardKey, { value: new Map<string, number>() });
const guardSessions = globals[guardKey];
if (!(guardSessions instanceof Map))
  throw new Error("Git rebase editor guard registry unavailable.");
const guards: Map<string, number> = guardSessions;

export function bindRebaseEditorGuard(sessionId: string): () => void {
  guards.set(sessionId, (guards.get(sessionId) ?? 0) + 1);
  return () => {
    const count = guards.get(sessionId);
    if (count && count > 1) guards.set(sessionId, count - 1);
    else guards.delete(sessionId);
  };
}

function hasRebaseEditorGuard(sessionId: string): boolean {
  return guards.get(sessionId) === 1;
}

export function hasRebaseEditorPlan(call: Call): boolean {
  return prepared.has(call);
}

/** Request a plan for this event only; the authority records original-source provenance. */
export function prepareKeepRebaseMessage(
  call: Call,
): { source: string; command: string } | false | undefined {
  prepared.delete(call);
  const input = call.input;
  const source = input.command;
  if (typeof source !== "string") return;
  const request = parseKeepRebaseMessage(source);
  if (!request) return;
  const editor = fixedRebaseEditor();
  if (!editor) return false;
  const command = `GIT_EDITOR=${editor} ${request.git}`;
  prepared.set(call, { input, source, command, editor });
  return { source, command };
}

const unverified = "The literal Git rebase editor could not be verified.";

/** Only the real gate receives the capability to arm this prepared plan. */
export function bindRebaseEditorGate(
  event: unknown,
  recheck: PolicyRecheck,
  sessionId: string | null,
) {
  const call = event as Call;
  const plan = event && typeof event === "object" ? prepared.get(event) : undefined;
  const check = (includeTarget = true): string | true => {
    if (!sessionId || !hasRebaseEditorGuard(sessionId))
      return "The final static Bash guard is unavailable for this rebase continuation.";
    if (
      !plan ||
      call.input !== plan.input ||
      call.input.command !== plan.command ||
      !trustedEditor(plan.editor)
    )
      return unverified;
    return recheck(plan.source, plan.command, includeTarget);
  };
  return {
    check,
    approve(finish: (result: string | true) => void): string | true {
      if (!plan || prepared.get(call) !== plan || plan.approval) return unverified;
      const result = check();
      if (result === true) plan.approval = { check, finish };
      else prepared.delete(call);
      return result;
    },
  };
}

/** undefined means this event had no plan (so ordinary prefix rules apply). */
export function consumeRebaseEditorPlan(
  call: Call,
  checkStaticDeny: (source: string, execution: string) => string | true,
): string | true | undefined {
  const plan = prepared.get(call);
  if (!plan) return;
  prepared.delete(call); // A plan authorizes no future guard invocation, even on this object.
  let result: string | true;
  try {
    result = plan.approval?.check() ?? unverified;
    if (result === true) result = checkStaticDeny(plan.source, plan.command);
  } catch {
    result = unverified;
  }
  finishPlan(plan, result);
  return result;
}

/** Finalize a static refusal that occurs before the normal plan consumption. */
export function refuseRebaseEditorPlan(call: Call, reason: string): void {
  const plan = prepared.get(call);
  if (!plan) return;
  prepared.delete(call);
  finishPlan(plan, reason);
}

function finishPlan(plan: Plan, result: string | true): void {
  try {
    plan.approval?.finish(result);
  } catch {
    // Reporting is best effort; it cannot change the guard's decision.
  }
}
