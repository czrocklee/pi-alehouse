import type { readSettingsFiles } from "./settings-files.mjs";

/** Save refusal or failure, including any rollback and cleanup diagnostics. */
export class SettingsWriteError extends Error {}
/** The destination and exact admitted text used for a save review. */
export interface ReviewedSettingsTarget {
  readonly path: string;
  readonly target: string;
  /** The destination's identity, or undefined when it does not exist. */
  readonly file: { readonly dev: bigint; readonly ino: bigint } | undefined;
  /** A workspace save must not take a lock at a redirected user source. */
  readonly userSource: string | undefined;
  readonly files: Readonly<ReturnType<typeof readSettingsFiles>>;
}
/** The file a save to `scope` would write and the admitted texts to review.
 * Neither scope saves through a symlink at the final filename. */
export function settingsTarget(
  location: { agentDir: string; cwd: string; projectTrusted: boolean },
  scope: "user" | "workspace",
): ReviewedSettingsTarget;
/** Save one settings file on an explicit user action: under the destination's
 * lock and the other layer's where writable, read both admitted files, take
 * `scope`'s new text from `update`, and write that file. An existing file is
 * written in place, so its owner, group, mode and ACL stay. A missing one is
 * created, never over a file that appeared meanwhile. Readers wait on the
 * `alehouse.yaml.saving` marker, which can outlast the save or contain only
 * part of a backup. Final symlinks, hard links and read-only destinations are
 * errors. When given `reviewed`, checks the destination and exact contents
 * under the save locks before changing the file. Each locked directory is
 * held open through lock release. The file is changed through its directory.
 * A committed write returns a receipt even if cleanup needs attention. */
export function writeSettingsFile(
  location: { agentDir: string; cwd: string; projectTrusted: boolean },
  scope: "user" | "workspace",
  update: (files: { user: string | undefined; workspace: string | undefined }) => string,
  reviewed?: ReviewedSettingsTarget,
): { path: string; target: string; cleanupWarning?: string };
