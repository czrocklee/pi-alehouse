import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { SessionSource } from "./session-usage.ts";

export type CompactionStamp = Required<NonNullable<SessionSource["stamp"]>>;

/** Pi's read-only view need not expose getEntryCount. Recover the journal
 * revision at timing boundaries, never on each animation frame. */
export function compactionStamp({ manager, stamp }: SessionSource): CompactionStamp | undefined {
  if (!stamp) return;
  try {
    const count = stamp.count ?? manager.getEntries().length;
    return { ...stamp, count };
  } catch {
    return;
  }
}

interface IdlePosition {
  count: number;
  /** Unknown during navigation: a handler can compact before we see session_tree. */
  leaf?: string | null;
}

interface Evidence {
  sessionId: string;
  overlapped: boolean;
  idle: IdlePosition;
  windows: { idle: IdlePosition; end: number }[];
}

// Reload replaces the observer, not outstanding requests. A fork can reuse
// the manager with a different ID. Never retain a reader, signal or callback.
const KEY = Symbol.for("pi-alehouse:lantern:compaction-evidence:v1");

export function compactionEvidence(manager: SessionSource["manager"], sessionId: string) {
  const globals = globalThis as unknown as { [KEY]?: WeakMap<object, Evidence> };
  const shared = (globals[KEY] ??= new WeakMap());
  const prior = shared instanceof WeakMap ? shared.get(manager) : undefined;
  if (prior?.sessionId === sessionId && prior.idle && Array.isArray(prior.windows)) return prior;
  const evidence: Evidence = { sessionId, overlapped: false, idle: { count: 0 }, windows: [] };
  if (shared instanceof WeakMap) shared.set(manager, evidence);
  return evidence;
}

/** Pi can report idle after one result while another request still waits in
 * an earlier hook. Preserve the pre-result selection boundary for every leaf
 * that request could have used, even across later results and navigations. */
export function rememberSettlement({ windows, idle }: Evidence, end: number | undefined) {
  const last = windows.at(-1);
  if (last?.end === Infinity) return;
  if (end === undefined) windows.push({ idle: { count: idle.count }, end: Infinity });
  else if (last?.idle === idle) last.end = end;
  else windows.push({ idle, end });
}

function preparationBoundary(evidence: Evidence, leaf: string, position: number) {
  // Without a tree move, only the leaf at idle and subsequent writes could
  // have been current. A later selection is safe for unrelated old bookmarks.
  const earliest = evidence.windows.find(
    ({ idle, end }) =>
      position <= end && (idle.leaf === undefined || leaf === idle.leaf || position > idle.count),
  );
  return Math.max(position, (earliest?.idle ?? evidence.idle).count);
}

interface CompactionPath {
  branch: readonly SessionEntry[] | undefined;
  count?: number;
  /** Full branch length when only its tail was read. */
  depth?: number;
}

/** Navigation can hide a new selection or expose an old checkpoint. Require
 * ancestry on the active branch and check write order independently. */
export function writesSince(
  manager: SessionSource["manager"],
  path: CompactionPath | undefined,
  start: CompactionStamp | undefined | { leaf: string | undefined; preparation: Evidence },
): readonly SessionEntry[] | undefined {
  if (!path?.branch || path.count === undefined || !start?.leaf) return;
  const { branch, count: end, depth = branch.length } = path;
  const anchor = branch.findLastIndex((entry) => entry.id === start.leaf);
  if (anchor < 0) return;
  if ("count" in start && start.count === end) return [];
  if (end === depth && anchor === branch.length - 1) return [];
  try {
    // A linear journal contains exactly the branch; its suffix suffices.
    const linear = end === depth;
    const entries = linear ? branch : manager.getEntries();
    const offset = linear ? depth - branch.length : 0;
    let from: number;
    if ("preparation" in start) {
      const position = linear
        ? offset + anchor + 1
        : entries.findLastIndex((entry) => entry.id === start.leaf) + 1;
      if (!position) return;
      from = preparationBoundary(start.preparation, start.leaf, position);
    } else from = start.count;
    if (from < offset || from > end || end > offset + entries.length) return;
    return entries.slice(from - offset, end - offset);
  } catch {
    // Unknown interval: no timing sample.
  }
}
