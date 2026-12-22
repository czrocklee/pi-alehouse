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
import { dirname, isAbsolute, join, resolve } from "node:path";
import { checkUserSettingsDirectory, readSettingsSnapshot } from "./settings-files.mjs";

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
  const agentDir = directory(location.agentDir);
  const cwd = directory(location.cwd);
  if (!location.projectTrusted) checkUserSettingsDirectory(agentDir, cwd);
  return { agentDir, cwd };
}

/**
 * @typedef {{path: string, target: string, dir: string, shown: string,
 *   file: import("node:fs").BigIntStats | undefined, makeDir: boolean}} Destination
 * @typedef {{readonly path: string, readonly target: string,
 *   readonly file: FileIdentity | undefined,
 *   readonly userSource: string | undefined,
 *   readonly files: Readonly<ReturnType<typeof readSettingsSnapshot>["files"]>}} ReviewedSettingsTarget
 * @typedef {Pick<Destination, "target" | "dir" | "shown">} LockLayer
 * @typedef {{dir: string, shown: string, fd?: number, file?: FileIdentity}} HeldTarget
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
  const { files, userSource } = readSettingsSnapshot({
    agentDir,
    cwd,
    projectTrusted: location.projectTrusted,
  });
  const now = destination(agentDir, cwd, scope);
  if (
    now.target !== target ||
    !sameIdentity(now.file, file) ||
    (files[scope] !== undefined) !== !!file
  )
    fail(`${shown} changed during review; try again`);
  return { path, target, file: file && { dev: file.dev, ino: file.ino }, userSource, files };
}

/** @param {string} path */
function writable(path) {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch (error) {
    // An I/O failure is not evidence that the other layer needs no lock.
    if (code(error) === "EACCES" || code(error) === "EROFS") return false;
    fail(`Cannot check write access to ${path} (${code(error) ?? "I/O error"})`);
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

/** `name` in the directory open as `dir`, wherever links now lead.
 * Linux /proc is required, as for the reader. @param {number} dir @param {string} name */
const inside = (dir, name) => `/proc/self/fd/${dir}/${name}`;

/** @param {number} fd @param {Buffer} bytes */
function writeAt(fd, bytes) {
  for (let at = 0; at < bytes.length;) {
    const written = writeSync(fd, bytes, at, bytes.length - at, at);
    if (written === 0) fail("(write made no progress)");
    at += written;
  }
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

/** @param {unknown} error */
const ioIssue = (error) =>
  error instanceof SettingsWriteError ? error.message : `(${code(error) ?? "I/O error"})`;

/** @param {number} fd @param {() => void} use */
function useAndClose(fd, use) {
  try {
    use();
  } catch (error) {
    const issue = close(fd);
    if (issue) fail(`${ioIssue(error)}; ${issue}`);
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

/** Keep the lock open too: even if unlinked, its inode cannot be reused
 * for a different writer's lock until we finish checking ownership.
 * @param {LockLayer} layer @param {number} at */
function lock(layer, at) {
  const path = `${layer.target}.lock`;
  const lockPath = inside(at, `${NAME}.lock`);
  try {
    return { path, lockPath, fd: openSync(lockPath, CREATE, 0o600) };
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

/** @param {ReturnType<typeof lock>} held */
function ownsLock(held) {
  return sameIdentity(fstatSync(held.fd, { bigint: true }), entry(held.lockPath));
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
  const options = { agentDir, cwd, projectTrusted: location.projectTrusted };
  /** @type {LockLayer | undefined} */ let user;
  const linked = scope === "workspace" && entry(join(agentDir, NAME))?.isSymbolicLink();
  let source;
  if (linked) {
    // Admit the link before touching its source directory. Only a source
    // named alehouse.yaml can also be a direct save destination elsewhere.
    source = readSettingsSnapshot(options).userSource;
    if (!source) fail("The user settings source changed; review it again");
    if (source.endsWith(`/${NAME}`)) user = { target: source, dir: dirname(source), shown: source };
  } else {
    const direct = scope === "user" ? own : destination(agentDir, cwd, "user");
    user = direct;
    source = direct.file && direct.target;
  }
  if (scope === "workspace" && reviewed && reviewed.userSource !== source)
    fail("The user settings source changed; review it again");
  let workspace = scope === "workspace" ? own : undefined;
  if (scope === "user" && location.projectTrusted)
    workspace = destination(agentDir, cwd, "workspace");
  if (exists) requireWritable(target, shown);
  requireWritable(makeDir ? cwd : dir, shown, makeDir ? cwd : dir);
  let made;
  if (makeDir) {
    try {
      mkdirSync(dir);
    } catch (cause) {
      throw new SettingsWriteError(`Cannot create ${dir} ${ioIssue(cause)}`, { cause });
    }
    try {
      made = entry(dir);
    } catch (cause) {
      throw new SettingsWriteError(
        `Created ${dir}, but could not verify it ${ioIssue(cause)}; the directory was not removed`,
        { cause },
      );
    }
    if (!made?.isDirectory()) fail(`Created ${dir}, but it is no longer a directory at that path`);
  }
  /** @type {ReturnType<typeof lock>[]} */ const locks = [];
  /** @type {HeldTarget} */ const heldTarget = { dir, shown };
  /** @type {number | undefined} */ let at;
  /** @type {number | undefined} */ let otherAt;
  let saved = false;
  let markerWarning;
  let failure;
  const cleanupIssues = [];
  try {
    // Every change below goes through the directory the review named, held
    // open, never through a path a link could redirect meanwhile.
    at = openSync(dir, DIR);
    // The other layer is locked too wherever a save could write it: every
    // review compares against both. User first, so two saves never cross.
    for (const layer of [user, workspace]) {
      if (layer === own) {
        locks.push(lock(own, at));
        continue;
      }
      if (!layer || !entry(layer.dir)?.isDirectory()) continue;
      if (!writable(layer.dir)) {
        if (entry(`${layer.target}.lock`))
          fail(`Another save holds ${layer.target}.lock; review it again`);
        continue;
      }
      otherAt = openSync(layer.dir, DIR | constants.O_NOFOLLOW);
      if (readlinkSync(`/proc/self/fd/${otherAt}`) !== layer.dir)
        fail(`${layer.shown} changed during the save; try again`);
      locks.push(lock(layer, otherAt));
    }
    if (exists) heldTarget.fd = openSync(inside(at, NAME), constants.O_RDWR | constants.O_NOFOLLOW);
    const { fd } = heldTarget;
    const { files, userSource } = readSettingsSnapshot(options);
    if (scope === "workspace" && source !== userSource)
      fail("The user settings source changed; review it again");
    // Recheck the write destination once its directory is held and both
    // layers have been read.
    const now = destination(agentDir, cwd, scope);
    if (
      now.target !== target ||
      (files[scope] !== undefined) !== exists ||
      readlinkSync(`/proc/self/fd/${at}`) !== dir
    )
      fail(`${shown} changed during the save; try again`);
    const previous = Buffer.from(files[scope] ?? "");
    const directoryFd = at;
    // The opened file is still the one the path names and the text read,
    // checked again just before writing.
    const unchanged = () => {
      if (fd === undefined) return undefined;
      const opened = fstatSync(fd, { bigint: true });
      const named = entry(inside(directoryFd, NAME));
      if (!opened.isFile() || !sameIdentity(named, opened) || !readAll(fd).equals(previous))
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
    // A source lock doesn't pin a link. Recheck it and any unlocked layer
    // after preparing the edit, including a workspace directory that appeared.
    if (
      linked ||
      (workspace && otherAt === undefined && (workspace === own || entry(workspace.dir)))
    ) {
      const other = scope === "user" ? "workspace" : "user";
      const current = readSettingsSnapshot(options);
      if (current.files[other] !== files[other] || (linked && current.userSource !== source))
        fail("The settings files changed during this save; review it again");
    }
    for (const held of locks) {
      if (!ownsLock(held)) fail(`Cannot save ${shown}: lost lock ${held.path}`);
    }
    if (opened) heldTarget.file = opened;
    markerWarning = write(heldTarget, at, previous, Buffer.from(text));
    saved = true;
  } catch (error) {
    // Refusals carry their own words; a file system error names the file.
    failure = code(error) ? new SettingsWriteError(`Cannot save ${shown} (${code(error)})`) : error;
  } finally {
    if (heldTarget.fd !== undefined) cleanupIssues.push(close(heldTarget.fd));
    for (const held of locks.reverse()) {
      try {
        if (ownsLock(held)) unlinkSync(held.lockPath);
        else if (saved) cleanupIssues.push(`lost lock ${held.path}`);
      } catch (error) {
        cleanupIssues.push(`could not release ${held.path} (${code(error) ?? "I/O error"})`);
      }
      cleanupIssues.push(close(held.fd));
    }
    if (otherAt !== undefined) cleanupIssues.push(close(otherAt));
    if (made && !saved) {
      try {
        if (sameIdentity(made, entry(dir))) rmdirSync(dir);
      } catch (error) {
        // A retained marker or another file still needs the directory.
        if (code(error) !== "ENOTEMPTY" && code(error) !== "ENOENT")
          cleanupIssues.push(`could not remove ${dir} (${code(error) ?? "I/O error"})`);
      }
    }
    if (at !== undefined) cleanupIssues.push(close(at));
  }
  const issues = [...cleanupIssues, markerWarning].filter(Boolean).join("; ");
  if (!saved) {
    if (issues && failure instanceof Error)
      throw new SettingsWriteError(`${failure.message}; ${issues}`, { cause: failure });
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
 * @param {HeldTarget} held @param {number} at
 * @param {Buffer} previous @param {Buffer} bytes */
function write(held, at, previous, bytes) {
  const { dir, shown, fd } = held;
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
  const refusal = (error) => {
    const issue = ioIssue(error);
    return `Cannot save ${shown}${issue.startsWith("(") ? "" : ":"} ${issue}`;
  };
  // Never remove an unverified marker or recommend it for recovery.
  function markerIssue(forRecovery = false) {
    const issue = `could not verify ${marker}`;
    try {
      if (!backup || !sameIdentity(backup, entry(markerPath))) return issue;
      // Identity suffices for cleanup. Only recommend a backup if its bytes
      // still match the original, even after a failed rollback.
      if (forRecovery) {
        const copy = openSync(
          markerPath,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        let matches = false;
        useAndClose(copy, () => {
          const opened = fstatSync(copy, { bigint: true });
          matches =
            sameIdentity(backup, opened) &&
            opened.size === BigInt(previous.length) &&
            readAll(copy).equals(previous);
        });
        if (!matches) return issue;
      }
    } catch (error) {
      return `${issue} ${ioIssue(error)}`;
    }
  }
  function syncDirectory() {
    try {
      fsyncSync(at);
    } catch (error) {
      return `could not sync ${dir} (${code(error) ?? "I/O error"})`;
    }
  }
  // Cleanup reports an issue, never decides whether the target was committed.
  function removeMarker(incomplete = false) {
    const warning = incomplete ? "; the backup may be incomplete" : "";
    let issue = markerIssue();
    try {
      if (issue) issue += warning;
      else unlinkSync(markerPath);
    } catch (error) {
      issue = `could not remove ${marker} (${code(error) ?? "I/O error"})${warning}. After checking the settings and that no save is active, you can remove this marker.`;
    }
    return [issue, syncDirectory()].filter(Boolean).join("; ");
  }
  try {
    useAndClose(out, () => {
      backup = fstatSync(out, { bigint: true });
      writeAt(out, previous);
    });
    const issue = syncDirectory();
    if (issue) fail(issue);
  } catch (error) {
    const outcome = `${refusal(error)}; target unchanged`;
    const issue = removeMarker(true);
    fail(issue ? `${outcome}, but ${issue}` : outcome);
  }
  const targetPath = inside(at, NAME);
  // An editor may have replaced the name while the original was open. Never
  // unlink that replacement or report our bytes as the contents of its file.
  /** @param {string} failure */
  function confirmTarget(failure) {
    // Reuse the verified identity even if further fstat calls would fail.
    const expected = held.file;
    let reason;
    try {
      if (expected && sameIdentity(expected, entry(targetPath))) return;
      reason = expected ? "target changed" : "could not verify target";
    } catch (error) {
      reason = `could not verify target: ${code(error) ?? "I/O error"}`;
    }
    fail(`${failure} (${reason}); check the settings and ${marker}`);
  }
  try {
    if (fd === undefined) {
      const target = openSync(targetPath, CREATE, 0o666);
      // Closing the writer is part of a first save, but must not free the
      // inode before confirmation or rollback. Reopen the descriptor, not
      // the name. If this fails, the original stays held through cleanup.
      held.fd = target;
      held.file = fstatSync(target, { bigint: true });
      held.fd = openSync(`/proc/self/fd/${target}`, constants.O_RDONLY);
      useAndClose(target, () => writeAt(target, bytes));
      const issue = syncDirectory();
      if (issue) fail(issue);
    } else writeAt(fd, bytes);
  } catch (error) {
    const failed = refusal(error);
    let outcome = `${failed}; target unchanged by this save`;
    if (held.fd !== undefined) confirmTarget(`${failed}; not rolled back`);
    const created = fd === undefined && held.fd !== undefined;
    try {
      if (created) {
        unlinkSync(targetPath);
        outcome = `${failed}; new file removed`;
      } else if (fd !== undefined) {
        writeAt(fd, previous);
        outcome = `${failed}; previous text restored`;
      }
    } catch (rollback) {
      const recovery =
        markerIssue(true) ??
        (created
          ? `the file did not exist before; check the partial file and empty marker ${marker}`
          : `its previous text is in ${marker}`);
      fail(`${failed}; rollback failed ${ioIssue(rollback)}; ${recovery}`);
    }
    if (fd !== undefined) confirmTarget(`${failed}; cannot confirm rollback`);
    const issue = removeMarker();
    if (issue) fail(`${outcome}, but ${issue}`);
    if (code(error) === "EEXIST") fail(`${shown} appeared during the save; try again`);
    fail(outcome);
  }
  confirmTarget(`Cannot confirm save of ${shown}`);
  return removeMarker();
}
