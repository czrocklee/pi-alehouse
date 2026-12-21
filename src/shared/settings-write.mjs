import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readlinkSync,
  readSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { readSettingsFiles } from "./settings-files.mjs";

// The one place that writes alehouse.yaml: the user's or the trusted
// workspace's, on an explicit save. Cooperating Alehouse writers take locks
// and readers wait out the save marker; this is not a defense against hostile
// concurrent changes to the files.
const NAME = "alehouse.yaml";
/** Beside the file while a save writes it, holding its previous text; the
 * reader waits while it exists. Cleanup can fail even after a successful write. */
const SAVING = `${NAME}.saving`;
const MAX_BYTES = 1024 * 1024;
const CREATE = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
const DIR = constants.O_RDONLY | constants.O_DIRECTORY;

/** Save refusal or failure, including any rollback and cleanup diagnostics. */
export class SettingsWriteError extends Error {}
/** @param {string} message @returns {never} */
function fail(message) {
  throw new SettingsWriteError(message);
}
/** @param {unknown} error */
const code = (error) => /** @type {NodeJS.ErrnoException} */ (error)?.code;

/** @param {unknown} path */
function directory(path) {
  if (
    typeof path !== "string" ||
    !isAbsolute(path) ||
    path.includes("\0") ||
    path.split("/").includes("..")
  )
    fail("Expected an absolute settings directory without parent traversal");
  return resolve(path);
}

/** @param {string} path */
function entry(path) {
  return lstatSync(path, { bigint: true, throwIfNoEntry: false });
}

/** @typedef {{readonly dev: bigint, readonly ino: bigint}} FileIdentity */
/** @param {FileIdentity | undefined} a @param {FileIdentity | undefined} b */
function sameIdentity(a, b) {
  return a?.dev === b?.dev && a?.ino === b?.ino;
}

/** @param {string} path @param {string} shown */
function real(path, shown) {
  try {
    return realpathSync.native(path);
  } catch {
    return fail(`Cannot save ${shown}: ${path} does not exist`);
  }
}

/** @param {{agentDir: string, cwd: string, projectTrusted: boolean}} location
 * @param {"user" | "workspace"} scope */
function checked(location, scope) {
  if (scope !== "user" && scope !== "workspace") fail("Unknown settings scope");
  if (typeof location?.projectTrusted !== "boolean")
    fail("Expected an explicit project trust decision");
  if (scope === "workspace" && !location.projectTrusted)
    fail("Saving workspace settings needs a trusted project");
  return { agentDir: directory(location.agentDir), cwd: directory(location.cwd) };
}

/**
 * @typedef {{path: string, target: string, dir: string, shown: string,
 *   file: import("node:fs").BigIntStats | undefined, makeDir: boolean}} Destination
 * @typedef {{readonly path: string, readonly target: string,
 *   readonly file: FileIdentity | undefined,
 *   readonly files: Readonly<ReturnType<typeof readSettingsFiles>>}} ReviewedSettingsTarget
 */

/** Where a save to `scope` writes. Only the user settings directory may be
 * linked; neither scope saves through a link at `alehouse.yaml` itself.
 * @param {string} agentDir @param {string} cwd @param {"user" | "workspace"} scope
 * @returns {Destination} */
function destination(agentDir, cwd, scope) {
  if (scope === "user") {
    const path = join(agentDir, NAME);
    const dir = real(agentDir, path);
    const target = join(dir, NAME);
    const shown = target === path ? path : `${path} (at ${target})`;
    const file = entry(target);
    if (file?.isSymbolicLink())
      fail(
        `${shown} is a link; edit the source that manages it (for example, Home Manager configuration), or use a regular file`,
      );
    return { path, target, dir, shown, file, makeDir: false };
  }
  if (real(cwd, cwd) !== cwd) fail(`Cannot save to ${cwd}: the working directory is a link`);
  const dir = join(cwd, ".pi");
  const path = join(dir, NAME);
  const found = entry(dir);
  if (found && !found.isDirectory()) fail(`${dir} must be a directory, not a link or a file`);
  const file = found && entry(path);
  if (file?.isSymbolicLink()) fail(`${path} is a link; workspace settings must be a regular file`);
  return { path, target: path, dir, shown: path, file, makeDir: !found };
}

/** The destination and the admitted texts to use for review. A save can
 * then check the path, destination identity (or absence), and both texts.
 * @param {{agentDir: string, cwd: string, projectTrusted: boolean}} location
 * @param {"user" | "workspace"} scope
 * @returns {ReviewedSettingsTarget} */
export function settingsTarget(location, scope) {
  const { agentDir, cwd } = checked(location, scope);
  const { path, target, file, shown } = destination(agentDir, cwd, scope);
  const files = readSettingsFiles({ agentDir, cwd, projectTrusted: location.projectTrusted });
  const now = destination(agentDir, cwd, scope);
  if (
    now.target !== target ||
    !sameIdentity(now.file, file) ||
    (files[scope] !== undefined) !== !!file
  )
    fail(`${shown} changed during review; try again`);
  return { path, target, file: file && { dev: file.dev, ino: file.ino }, files };
}

/** @param {string} path */
function writable(path) {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Refuse, naming the file, when `path` (it or its directory) cannot be written.
 * @param {string} path @param {string} shown @param {string} [dir] */
function requireWritable(path, shown, dir) {
  try {
    accessSync(path, constants.W_OK);
  } catch (error) {
    const reason = code(error) === "EROFS" ? "is on a read-only file system" : "is not writable";
    fail(dir ? `Cannot save ${shown}: ${dir} ${reason}` : `${shown} ${reason}`);
  }
}

/** @param {number} dir */
function syncDirectory(dir) {
  try {
    fsyncSync(dir);
  } catch {
    // The data is synced; only its directory entry's durability is unconfirmed.
  }
}

/** `name` in the directory open as `dir`, wherever links now lead.
 * Linux /proc is required, as for the reader. @param {number} dir @param {string} name */
const inside = (dir, name) => `/proc/self/fd/${dir}/${name}`;

/** @param {number} fd @param {Buffer} bytes */
function writeAt(fd, bytes) {
  for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at, bytes.length - at, at);
  ftruncateSync(fd, bytes.length);
  fsyncSync(fd);
}

/** Close once, without losing a prior failure or interrupting other cleanup.
 * @param {number} fd */
function close(fd) {
  try {
    closeSync(fd);
  } catch (error) {
    return `close failed (${code(error) ?? "I/O error"})`;
  }
}

/** @param {number} fd @param {() => void} use */
function writeAndClose(fd, use) {
  try {
    use();
  } catch (error) {
    const issue = close(fd);
    if (issue) fail(`(${code(error) ?? "write failed"}); ${issue}`);
    throw error;
  }
  const issue = close(fd);
  if (issue) fail(issue);
}

/** @param {number} fd */
function readAll(fd) {
  const bytes = Buffer.alloc(Math.min(fstatSync(fd).size, MAX_BYTES) + 1);
  let length = 0;
  while (length < bytes.length) {
    const n = readSync(fd, bytes, length, bytes.length - length, length);
    if (!n) break;
    length += n;
  }
  return bytes.subarray(0, length);
}

/** Take the lock beside `layer`'s file: one save at a time. `at` holds the
 * file's directory open through acquisition and release.
 * @param {Destination} layer @param {string[]} held @param {number} at */
function lock(layer, held, at) {
  const path = `${layer.target}.lock`;
  const lockPath = inside(at, `${NAME}.lock`);
  try {
    const fd = openSync(lockPath, CREATE, 0o600);
    held.push(lockPath);
    closeSync(fd);
  } catch (error) {
    if (code(error) === "EEXIST")
      fail(`Another save holds ${path}; if no Pi is saving, delete it and try again`);
    fail(
      code(error) === "EROFS"
        ? `${layer.shown} is on a read-only file system`
        : `Cannot lock ${path}`,
    );
  }
}

/** Save one settings file. Under the locks of both layers a save reads (the
 * other layer's only where a save could write it), read both admitted files
 * as consumers do, pass them to `update` for the new text of `scope`'s file,
 * then write that file. An existing file is written in place, so its owner,
 * group, mode and ACL stay; a missing one is created, never over a file that
 * appeared meanwhile. While the file is written, a marker beside it holds its
 * previous text and the reader waits. A final symlink or read-only destination
 * is an error. If `reviewed` is supplied, refuse a different destination or
 * changed contents before calling `update`. The destination's directory is
 * held open and every change goes through it. A committed write returns the
 * path and target even if marker removal or a final close needs attention.
 * @param {{agentDir: string, cwd: string, projectTrusted: boolean}} location
 * @param {"user" | "workspace"} scope
 * @param {(files: {user: string | undefined, workspace: string | undefined}) => string} update
 * @param {ReviewedSettingsTarget} [reviewed]
 * @returns {{path: string, target: string, cleanupWarning?: string}} */
export function writeSettingsFile(location, scope, update, reviewed) {
  const { agentDir, cwd } = checked(location, scope);
  const own = destination(agentDir, cwd, scope);
  const { path, target, dir, shown, file, makeDir } = own;
  const exists = !!file;
  if (reviewed && (reviewed.path !== path || reviewed.target !== target))
    fail(`${shown} is not the file you reviewed this save for; review it again`);
  // A final user link can still supply the user layer to a workspace save,
  // but is not a writable destination to lock. The reader admits its text.
  let user = scope === "user" ? own : undefined;
  if (scope === "workspace" && !entry(join(agentDir, NAME))?.isSymbolicLink())
    user = destination(agentDir, cwd, "user");
  let workspace = scope === "workspace" ? own : undefined;
  if (scope === "user" && location.projectTrusted)
    workspace = destination(agentDir, cwd, "workspace");
  if (exists) requireWritable(target, shown);
  requireWritable(makeDir ? cwd : dir, shown, makeDir ? cwd : dir);
  let made = false;
  if (makeDir) {
    try {
      mkdirSync(dir);
      made = true;
    } catch {
      fail(`Cannot create ${dir}`);
    }
  }
  /** @type {string[]} */ const locks = [];
  /** @type {number | undefined} */ let fd;
  /** @type {number | undefined} */ let at;
  /** @type {number | undefined} */ let otherAt;
  let saved = false;
  let markerWarning;
  let failure;
  const closeIssues = [];
  try {
    // Every change below goes through the directory the review named, held
    // open, never through a path a link could redirect meanwhile.
    at = openSync(dir, DIR);
    // The other layer is locked too wherever a save could write it: every
    // review compares against both. User first, so two saves never cross.
    for (const layer of [user, workspace]) {
      if (layer === own) lock(own, locks, at);
      else if (layer && entry(layer.dir)?.isDirectory() && writable(layer.dir)) {
        otherAt = openSync(layer.dir, DIR | constants.O_NOFOLLOW);
        if (readlinkSync(`/proc/self/fd/${otherAt}`) !== layer.dir)
          fail(`${layer.shown} changed during the save; try again`);
        lock(layer, locks, otherAt);
      }
    }
    if (exists) fd = openSync(inside(at, NAME), constants.O_RDWR | constants.O_NOFOLLOW);
    const files = readSettingsFiles({ agentDir, cwd, projectTrusted: location.projectTrusted });
    // Recheck the write destination once its directory is held and both
    // layers have been read.
    const now = destination(agentDir, cwd, scope);
    const before = files[scope];
    if (
      now.target !== target ||
      (before !== undefined) !== exists ||
      readlinkSync(`/proc/self/fd/${at}`) !== dir
    )
      fail(`${shown} changed during the save; try again`);
    const directoryFd = at;
    // The opened file is still the one the path names and the text read,
    // checked again just before writing.
    const unchanged = () => {
      if (fd === undefined) return undefined;
      const opened = fstatSync(fd, { bigint: true });
      const named = entry(inside(directoryFd, NAME));
      if (
        !opened.isFile() ||
        !sameIdentity(named, opened) ||
        !readAll(fd).equals(Buffer.from(/** @type {string} */ (before), "utf8"))
      )
        fail(`${shown} changed during the save; try again`);
      if (opened.nlink > 1n) fail(`${shown} has other hard links; edit it instead`);
      return opened;
    };
    const opened = unchanged();
    if (reviewed) {
      if (!sameIdentity(reviewed.file, opened))
        fail(`${shown} is not the file you reviewed this save for; review it again`);
      if (reviewed.files.user !== files.user || reviewed.files.workspace !== files.workspace)
        fail("The settings files changed since you reviewed this save; review it again");
    }
    const text = update(files);
    if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > MAX_BYTES)
      fail("Expected at most 1 MiB of settings text");
    unchanged();
    markerWarning = write(own, at, fd, Buffer.from(before ?? ""), Buffer.from(text));
    saved = true;
  } catch (error) {
    // Refusals carry their own words; a file system error names the file.
    failure = code(error) ? new SettingsWriteError(`Cannot save ${shown} (${code(error)})`) : error;
  } finally {
    if (fd !== undefined) closeIssues.push(close(fd));
    // Release each lock through the directory in which it was acquired, even
    // if the path now names a different directory and someone else's lock.
    for (const held of locks.reverse()) {
      try {
        unlinkSync(held);
      } catch {
        // A lock that cannot be removed is reported by the next save.
      }
    }
    if (otherAt !== undefined) closeIssues.push(close(otherAt));
    if (at !== undefined) closeIssues.push(close(at));
    if (made && !saved) {
      try {
        rmdirSync(dir);
      } catch {
        // Not empty: something else now uses it.
      }
    }
  }
  const issues = [...closeIssues, markerWarning].filter(Boolean).join("; ");
  if (!saved) {
    if (issues && failure instanceof SettingsWriteError) fail(`${failure.message}; ${issues}`);
    throw failure;
  }
  return issues
    ? { path, target, cleanupWarning: `Saved ${shown}, but ${issues}` }
    : { path, target };
}

/** Write `bytes` to the destination: in place through `fd`, or as a new file
 * in the directory open as `at`. The marker beside it holds `previous` until
 * the new bytes are synced. A failed write puts the previous bytes back, or
 * removes the new file; if even that fails, the marker stays for inspection.
 * @param {Destination} layer @param {number} at @param {number | undefined} fd
 * @param {Buffer} previous @param {Buffer} bytes */
function write({ dir, shown }, at, fd, previous, bytes) {
  const marker = join(dir, SAVING);
  const markerPath = inside(at, SAVING);
  let out;
  try {
    out = openSync(markerPath, CREATE, 0o600);
  } catch (error) {
    if (code(error) === "EEXIST")
      fail(
        `Cannot save ${shown}: marker already exists at ${marker}. Once no save is active, check the settings and marker; the backup may be incomplete.`,
      );
    throw error;
  }
  /** @type {FileIdentity | undefined} */ let backup;
  /** @param {unknown} error */
  const refusal = (error) =>
    `Cannot save ${shown} ${error instanceof SettingsWriteError ? error.message : `(${code(error) ?? "write failed"})`}`;
  // Never remove an unverified marker or recommend it for recovery.
  function markerIssue() {
    const issue = `could not verify ${marker}`;
    try {
      if (!backup || !sameIdentity(backup, entry(markerPath))) return issue;
    } catch (error) {
      return `${issue} (${code(error) ?? "I/O error"})`;
    }
  }
  // Cleanup reports an issue, never decides whether the target was committed.
  function removeMarker(incomplete = false) {
    const warning = incomplete ? "; the backup may be incomplete" : "";
    const issue = markerIssue();
    try {
      if (issue) return `${issue}${warning}`;
      unlinkSync(markerPath);
    } catch (error) {
      return `could not remove ${marker} (${code(error) ?? "I/O error"})${warning}. After checking the settings and that no save is active, you can remove this marker.`;
    } finally {
      syncDirectory(at);
    }
  }
  try {
    writeAndClose(out, () => {
      backup = fstatSync(out, { bigint: true });
      writeAt(out, previous);
    });
  } catch (error) {
    const outcome = `${refusal(error)}; target unchanged`;
    const issue = removeMarker(true);
    fail(issue ? `${outcome}, but ${issue}` : outcome);
  }
  syncDirectory(at);
  let created = false;
  try {
    if (fd === undefined) {
      const target = openSync(inside(at, NAME), CREATE, 0o666);
      created = true;
      writeAndClose(target, () => writeAt(target, bytes));
      syncDirectory(at);
    } else writeAt(fd, bytes);
  } catch (error) {
    const failed = refusal(error);
    let outcome = `${failed}; target unchanged by this save`;
    try {
      if (created) {
        unlinkSync(inside(at, NAME));
        outcome = `${failed}; new file removed`;
      } else if (fd !== undefined) {
        writeAt(fd, previous);
        outcome = `${failed}; previous text restored`;
      }
    } catch (rollback) {
      const recovery =
        markerIssue() ??
        (created
          ? `the file did not exist before; check the partial file and empty marker ${marker}`
          : `its previous text is in ${marker}`);
      fail(`${failed}; rollback failed (${code(rollback) ?? "I/O error"}); ${recovery}`);
    }
    const issue = removeMarker();
    if (issue) fail(`${outcome}, but ${issue}`);
    if (code(error) === "EEXIST") fail(`${shown} appeared during the save; try again`);
    fail(outcome);
  }
  return removeMarker();
}
