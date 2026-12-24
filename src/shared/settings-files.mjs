import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readlinkSync,
  readSync,
  realpathSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

// Only filesystem admission and UTF-8 decoding live here. No settings discovery,
// YAML interpretation, deployment defaults, writes, or import-time I/O.
export const MAX_BYTES = 1024 * 1024;
export const NAME = "alehouse.yaml";
/** Readers wait from marker creation, before the backup is complete. A
 * leftover marker alone proves neither a usable backup nor a failed write. */
export const SAVING = `${NAME}.saving`;
/** How long a read waits for a save to finish, in steps. */
const WAIT_MS = 20;
const WAIT_STEPS = 50;
const READ = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;
const DIR = READ | constants.O_DIRECTORY;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
/** @typedef {import("node:fs").BigIntStats} Stat */
class SettingsFileError extends Error {}
/** @param {string} message @returns {never} */
function invalid(message) {
  throw new SettingsFileError(message);
}
/** @param {unknown} path @param {(message: string) => never} [reject] */
export function directory(path, reject = invalid) {
  if (
    typeof path !== "string" ||
    !isAbsolute(path) ||
    path.includes("\0") ||
    path.split("/").includes("..")
  )
    return reject("Expected an absolute settings directory without parent traversal");
  return resolve(path);
}

/** Retry the whole lookup within the reader's existing wait bound. */
class PendingSave extends Error {}
/** Only a named settings file has a save marker, not an arbitrary link target.
 * @param {string} path */
function hasMarker(path) {
  return (
    path.endsWith(`/${NAME}`) && !!lstatSync(join(dirname(path), SAVING), { throwIfNoEntry: false })
  );
}

/** Resolve the operator's declarative links before reading any bytes. Inspect
 * each link spelling as well as the destination: a user link through the named
 * workspace file must not promote it to the user layer, even if .pi is a link.
 * @param {string} path @param {Set<string>} workspace @param {boolean} [directoryOnly] */
function userTarget(path, workspace, directoryOnly = false) {
  let links = 0;
  let required = 0; // A missing suffix is optional; a dangling link target is not.
  let parts = path.split("/").filter(Boolean);
  lookup: for (;;) {
    if (workspace.has(join("/", ...parts))) invalid("User and workspace settings paths coincide");
    let current = "/";
    for (let i = 0; i < parts.length; i++) {
      const part = /** @type {string} */ (parts[i]);
      if (part === ".") continue; // Its predecessor was required to be a directory.
      const parent = current;
      current = join(parent, part);
      if (workspace.has(current)) invalid("User path traverses workspace settings");
      const leaf = i + 1 === parts.length;
      if (directoryOnly && leaf) return current;
      const stat = lstatSync(current, { throwIfNoEntry: false });
      // A failed save can leave its marker even if the leaf now points elsewhere.
      if (leaf && (!stat || stat.isSymbolicLink()) && hasMarker(current)) throw new PendingSave();
      if (!stat) {
        if (i < required) invalid("Dangling user settings link");
        return undefined;
      }
      if (stat.isSymbolicLink()) {
        if (++links > 40) invalid("Too many user settings links");
        const target = utf8.decode(readlinkSync(current, { encoding: "buffer" }));
        // Leading ../ resolves from the already-resolved parent. Interior ..
        // could cross another symlink before backing up; do not guess a target.
        let named = false;
        for (const step of target.split("/")) {
          if (step === ".." && named) invalid("Ambiguous user settings link with parent traversal");
          if (step && step !== "." && step !== "..") named = true;
        }
        const resolved = resolve(parent, target);
        // Carry the excluded name through directory links already traversed
        // on this user path. Never resolve the workspace just to find aliases.
        for (const name of [...workspace]) {
          if (name.startsWith(`${current}/`))
            workspace.add(join(resolved, name.slice(current.length)));
        }
        const targetParts = resolved.split("/").filter(Boolean);
        // POSIX requires a link ending in `/` or `/.` to name a directory.
        if (target.endsWith("/") || target.endsWith("/.")) targetParts.push(".");
        required = targetParts.length + Math.max(0, required - i - 1);
        parts = [...targetParts, ...parts.slice(i + 1)];
        continue lookup;
      }
      if (!leaf && !stat.isDirectory()) invalid("Invalid user settings directory");
    }
    return current;
  }
}

/** Resolving Pi's cwd is not a probe of its .pi entry.
 * @param {string} cwd @param {boolean} trusted */
function workspacePaths(cwd, trusted) {
  const physical = utf8.decode(realpathSync.native(cwd, { encoding: "buffer" }));
  if (trusted && physical !== cwd) invalid("Trusted working directory must not traverse symlinks");
  return new Set([join(cwd, ".pi", NAME), join(physical, ".pi", NAME)]);
}

/** Before the writer can even inspect or lock a user destination, exclude
 * aliases through the withheld workspace. Leave the final link to the writer.
 * @param {string} agentDir @param {string} cwd */
export function checkUserSettingsDirectory(agentDir, cwd) {
  try {
    userTarget(join(directory(agentDir), NAME), workspacePaths(directory(cwd), false), true);
  } catch (error) {
    if (error instanceof SettingsFileError) throw error;
    invalid("Cannot verify user settings directory");
  }
}

/** @param {Stat} a @param {Stat} b */
function sameFile(a, b) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.mode === b.mode &&
    a.nlink === b.nlink &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}
/** @param {number} fd @param {string} expected @param {() => boolean} [absent] */
function verifyPath(fd, expected, absent) {
  // Linux /proc is required. Compare bytes rather than lossy filename decoding.
  const actual = readlinkSync(`/proc/self/fd/${fd}`, { encoding: "buffer" });
  if (actual.equals(Buffer.from(expected))) return;
  // A failed first save can unlink the file and remove its new .pi directory.
  // Neither a move nor a replacement at the old name qualifies for a retry.
  if (
    absent &&
    actual.equals(Buffer.from(`${expected} (deleted)`)) &&
    fstatSync(fd).nlink === 0 &&
    absent()
  )
    throw new PendingSave();
  invalid("Settings path changed during lookup");
}

/** @param {string} path @param {number} flags @param {() => boolean} absent */
function openAfterLookup(path, flags, absent) {
  try {
    return openSync(path, flags);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT" && absent())
      throw new PendingSave();
    throw error;
  }
}
/** @param {string} path @param {string} expected @param {number[]} held
 * @param {() => boolean} absent */
function openFile(path, expected, held, absent) {
  const entry = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!entry) return undefined;
  if (!entry.isFile() || entry.size > MAX_BYTES)
    invalid("Expected a regular settings file of at most 1 MiB");
  const fd = openAfterLookup(path, READ, absent);
  held.push(fd);
  const stat = fstatSync(fd, { bigint: true });
  if (entry.dev !== stat.dev || entry.ino !== stat.ino)
    invalid("Settings file changed while opening");
  verifyPath(fd, expected, absent);
  // An in-place save can finish and remove its marker between lstat and open.
  if (!sameFile(entry, stat)) throw new PendingSave();
  return { fd, stat, expected, path, absent };
}
/** Allow one extra byte to detect growth, including at the size limit.
 * @param {number} fd @param {number} [size] */
export function readSettingsBytes(fd, size = fstatSync(fd).size) {
  const bytes = Buffer.alloc(Math.min(size, MAX_BYTES) + 1);
  let length = 0;
  while (length < bytes.length) {
    const n = readSync(fd, bytes, length, bytes.length - length, length);
    if (!n) break;
    length += n;
  }
  return bytes.subarray(0, length);
}

/** @param {NonNullable<ReturnType<typeof openFile>>} file */
function bytesOf({ fd, stat, expected, absent }) {
  const bytes = readSettingsBytes(fd, Number(stat.size));
  verifyPath(fd, expected, absent);
  if (bytes.length !== Number(stat.size) || !sameFile(stat, fstatSync(fd, { bigint: true })))
    return undefined;
  return bytes;
}
/** The file's text, once no save is writing it: read twice, with no save
 * marker before, between or after, and the same bytes both times. Undefined
 * while a save may be writing it.
 * @param {ReturnType<typeof openFile>} file
 * @returns {{text: string | undefined} | undefined} */
function settled(file) {
  if (!file) return { text: undefined };
  if (hasMarker(file.path)) return undefined;
  const first = bytesOf(file);
  if (!first || hasMarker(file.path)) return undefined;
  const second = bytesOf(file);
  if (!second || !first.equals(second) || hasMarker(file.path)) return undefined;
  return { text: utf8.decode(first) };
}
/** @param {number} ms */
function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
/** @param {string} cwd @param {number[]} held */
function openWorkspace(cwd, held) {
  const parent = openSync(cwd, DIR);
  held.push(parent);
  verifyPath(parent, cwd);
  const path = `/proc/self/fd/${parent}/.pi`;
  const dir = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!dir) return undefined;
  if (!dir.isDirectory()) invalid("Expected a workspace directory");
  const dirAbsent = () => {
    verifyPath(parent, cwd);
    return !lstatSync(path, { throwIfNoEntry: false });
  };
  const pi = openAfterLookup(path, DIR, dirAbsent);
  held.push(pi);
  const opened = fstatSync(pi, { bigint: true });
  if (dir.dev !== opened.dev || dir.ino !== opened.ino)
    invalid("Workspace directory changed while opening");
  const verifyDirectory = () => verifyPath(pi, join(cwd, ".pi"), dirAbsent);
  verifyDirectory();
  const target = `/proc/self/fd/${pi}/${NAME}`;
  const file = openFile(target, join(cwd, ".pi", NAME), held, () => {
    // Absence inside a detached .pi says nothing about its replacement.
    verifyDirectory();
    return !lstatSync(target, { throwIfNoEntry: false });
  });
  if (!file && hasMarker(target)) throw new PendingSave();
  return file;
}

/** Return the original text (including an empty file, BOM and line endings).
 * Undefined means absent or withheld by project trust. Retry an in-progress
 * save within a bound, then refuse rather than return a partial snapshot.
 * @param {{agentDir: string, cwd: string, projectTrusted: boolean}} options
 * @returns {{user: string | undefined, workspace: string | undefined}} */
export function readSettingsFiles(options) {
  return readSettingsSnapshot(options).files;
}

/** The writer needs the admitted physical user name from the same read to
 * coordinate with a save that addresses that source directly.
 * @param {{agentDir: string, cwd: string, projectTrusted: boolean}} options */
export function readSettingsSnapshot(options) {
  for (let step = 1; ; step++) {
    const snapshot = readOnce(options);
    if (snapshot) return snapshot;
    if (step === WAIT_STEPS)
      invalid(
        `Cannot read settings: could not obtain a stable snapshot. Try again. If ${SAVING} remains, confirm no save is active and check the settings and marker before removing it; the backup may be incomplete.`,
      );
    sleep(WAIT_MS);
  }
}

/** One read of both files, or undefined while a save may be writing one.
 * @param {{agentDir: string, cwd: string, projectTrusted: boolean}} options */
function readOnce({ agentDir, cwd, projectTrusted }) {
  if (typeof projectTrusted !== "boolean") invalid("Expected an explicit project trust decision");
  const user = join(directory(agentDir), NAME);
  cwd = directory(cwd);
  const workspace = join(cwd, ".pi", NAME);
  if (user === workspace) invalid("User and workspace settings paths coincide");
  /** @type {number[]} */ const held = [];
  let scope = "settings working directory";
  let failure = "";
  try {
    const excluded = workspacePaths(cwd, projectTrusted);
    scope = "user settings";
    const target = userTarget(user, excluded);
    // A first save can remove the regular leaf, not a link to another source.
    const userAbsent = () =>
      userTarget(user, excluded, true) === target && !lstatSync(user, { throwIfNoEntry: false });
    if (target !== undefined) {
      try {
        if (!realpathSync.native(user, { encoding: "buffer" }).equals(Buffer.from(target)))
          invalid("User settings link resolution changed");
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT" && userAbsent())
          return undefined;
        throw error;
      }
    }
    const userFile = target === undefined ? undefined : openFile(target, target, held, userAbsent);
    if (target !== undefined && !userFile) return undefined;
    if (!projectTrusted && userFile && userFile.stat.nlink !== 1n)
      invalid("Cannot distinguish linked settings scopes without project trust");
    scope = "workspace settings";
    const workspaceFile = projectTrusted ? openWorkspace(cwd, held) : undefined;
    if (
      userFile &&
      workspaceFile &&
      userFile.stat.dev === workspaceFile.stat.dev &&
      userFile.stat.ino === workspaceFile.stat.ino
    )
      invalid("User and workspace settings refer to the same file");
    scope = "user settings";
    const userText = settled(userFile);
    const current = userTarget(user, excluded);
    if (target !== current) {
      if (target === undefined) return undefined; // A new user file appeared; read both again.
      if (current === undefined && userFile) verifyPath(userFile.fd, target, userAbsent);
      invalid("User settings changed during lookup");
    }
    scope = "workspace settings";
    const workspaceText = settled(workspaceFile);
    if (!userText || !workspaceText) return undefined;
    // Each file settled on its own; the two must also be one moment's. If the
    // user file changed, or a workspace file appeared, while the workspace file
    // was read, read both again.
    scope = "user settings";
    const userAgain = settled(userFile);
    if (!userAgain || userAgain.text !== userText.text || target !== userTarget(user, excluded))
      return undefined;
    scope = "workspace settings";
    if (projectTrusted && !workspaceFile && openWorkspace(cwd, held)) return undefined;
    return { files: { user: userText.text, workspace: workspaceText.text }, userSource: target };
  } catch (error) {
    if (error instanceof PendingSave) return undefined;
    // Native errors may contain OS path spellings. Do not echo file contents.
    const reason =
      error instanceof SettingsFileError
        ? error.message
        : "invalid path, unreadable file, or invalid UTF-8";
    failure = `Cannot read ${scope}: ${reason}`;
  } finally {
    // Do not retry a failed close or let it hide a read failure or skip later closes.
    let closeFailed = false;
    for (const fd of held.reverse()) {
      try {
        closeSync(fd);
      } catch {
        closeFailed = true;
      }
    }
    if (closeFailed)
      invalid(failure ? `${failure}; close failed` : "Cannot read settings: close failed");
  }
  return invalid(failure);
}
