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
const MAX_BYTES = 1024 * 1024;
const NAME = "alehouse.yaml";
/** Beside a settings file while a save writes it, holding its previous text.
 * Only a save that stopped part way leaves it behind. */
const SAVING = `${NAME}.saving`;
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
/** @param {unknown} path */
function directory(path) {
  if (
    typeof path !== "string" ||
    !isAbsolute(path) ||
    path.includes("\0") ||
    path.split("/").includes("..")
  )
    invalid("Expected an absolute settings directory without parent traversal");
  return resolve(path);
}

/** Resolve the operator's declarative links before reading any bytes. Inspect
 * each link spelling as well as the destination: a user link through the named
 * workspace file must not promote it to the user layer, even if .pi is a link.
 * @param {string} path @param {Set<string>} workspace */
function userTarget(path, workspace) {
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
      const stat = lstatSync(current, { throwIfNoEntry: false });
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
        const targetParts = resolve(parent, target).split("/").filter(Boolean);
        // POSIX requires a link ending in `/` or `/.` to name a directory.
        if (target.endsWith("/") || target.endsWith("/.")) targetParts.push(".");
        required = targetParts.length + Math.max(0, required - i - 1);
        parts = [...targetParts, ...parts.slice(i + 1)];
        continue lookup;
      }
      if (i + 1 < parts.length && !stat.isDirectory()) invalid("Invalid user settings directory");
    }
    return current;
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
/** @param {number} fd @param {string} expected */
function verifyPath(fd, expected) {
  // Linux /proc is required. Fail closed if a parent was redirected or the
  // opened entry was moved. Compare bytes rather than lossy filename decoding.
  if (!readlinkSync(`/proc/self/fd/${fd}`, { encoding: "buffer" }).equals(Buffer.from(expected)))
    invalid("Settings path changed during lookup");
}
/** @param {string} path @param {string} expected @param {string} saving @param {number[]} held */
function openFile(path, expected, saving, held) {
  const entry = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!entry) return undefined;
  if (!entry.isFile() || entry.size > MAX_BYTES)
    invalid("Expected a regular settings file of at most 1 MiB");
  const fd = openSync(path, READ);
  held.push(fd);
  const stat = fstatSync(fd, { bigint: true });
  verifyPath(fd, expected);
  if (!sameFile(entry, stat)) invalid("Settings file changed while opening");
  return { fd, stat, expected, saving };
}
/** The file's bytes from its start, or undefined when they are not the size
 * it was opened with. @param {NonNullable<ReturnType<typeof openFile>>} file */
function bytesOf({ fd, stat, expected }) {
  const bytes = Buffer.alloc(Number(stat.size) + 1);
  let length = 0;
  while (length < bytes.length) {
    const n = readSync(fd, bytes, length, bytes.length - length, length);
    if (!n) break;
    length += n;
  }
  verifyPath(fd, expected);
  if (length !== Number(stat.size) || !sameFile(stat, fstatSync(fd, { bigint: true })))
    return undefined;
  return bytes.subarray(0, length);
}
/** Whether a save is writing the file, or stopped part way through it.
 * @param {ReturnType<typeof openFile>} file */
function saving(file) {
  return file !== undefined && lstatSync(file.saving, { throwIfNoEntry: false }) !== undefined;
}
/** The file's text, once no save is writing it: read twice, with no save
 * marker before, between or after, and the same bytes both times. Undefined
 * while a save may be writing it.
 * @param {ReturnType<typeof openFile>} file
 * @returns {{text: string | undefined} | undefined} */
function settled(file) {
  if (!file) return { text: undefined };
  if (saving(file)) return undefined;
  const first = bytesOf(file);
  if (!first || saving(file)) return undefined;
  const second = bytesOf(file);
  if (!second || !first.equals(second) || saving(file)) return undefined;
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
  if (!lstatSync(path, { throwIfNoEntry: false })) return undefined;
  const pi = openSync(path, DIR);
  held.push(pi);
  verifyPath(pi, join(cwd, ".pi"));
  return openFile(
    `/proc/self/fd/${pi}/${NAME}`,
    join(cwd, ".pi", NAME),
    `/proc/self/fd/${pi}/${SAVING}`,
    held,
  );
}

/** Read only the two named settings sources. Only absence yields undefined;
 * text (including an empty file, BOM and line endings) is not parsed settings.
 * A file a save is writing is read once the save ends: never part written.
 * @param {{agentDir: string, cwd: string, projectTrusted: boolean}} options
 * @returns {{user: string | undefined, workspace: string | undefined}} */
export function readSettingsFiles(options) {
  for (let step = 1; ; step++) {
    const files = readOnce(options);
    if (files) return files;
    if (step === WAIT_STEPS)
      invalid(
        `Cannot read settings: a save is writing them, or one stopped part way (${SAVING} beside the file holds its previous text; check the file, then delete it)`,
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
  try {
    // Resolving Pi's cwd is not a probe of its .pi entry. Without trust, no
    // workspace lookup (including lstat for an alias or a missing file) runs.
    const physicalCwd = utf8.decode(realpathSync.native(cwd, { encoding: "buffer" }));
    if (projectTrusted && physicalCwd !== cwd)
      invalid("Trusted working directory must not traverse symlinks");
    const excluded = new Set([workspace, join(physicalCwd, ".pi", NAME)]);
    scope = "user settings";
    const target = userTarget(user, excluded);
    if (
      target !== undefined &&
      !realpathSync.native(user, { encoding: "buffer" }).equals(Buffer.from(target))
    )
      invalid("User settings link resolution changed");
    const userFile =
      target === undefined
        ? undefined
        : openFile(target, target, join(dirname(target), SAVING), held);
    if (target !== undefined && !userFile) invalid("User settings disappeared while opening");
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
    if (target !== userTarget(user, excluded)) invalid("User settings changed during lookup");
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
    return { user: userText.text, workspace: workspaceText.text };
  } catch (error) {
    // Native errors may contain OS path spellings. Do not echo file contents.
    const reason =
      error instanceof SettingsFileError
        ? error.message
        : "invalid path, unreadable file, or invalid UTF-8";
    return invalid(`Cannot read ${scope}: ${reason}`);
  } finally {
    for (const fd of held.reverse()) closeSync(fd);
  }
}
