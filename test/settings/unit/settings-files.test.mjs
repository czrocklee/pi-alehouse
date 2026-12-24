import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { inspect } from "node:util";
import { readSettingsFiles } from "../../../src/shared/settings-files.mjs";

const fileName = "alehouse.yaml";
const absent = { user: undefined, workspace: undefined };
const privateMarker = "SYNTHETIC_SETTINGS_CONTENT_DO_NOT_ECHO";

function fixture(t) {
  const scratch = mkdtempSync(join(tmpdir(), "alehouse-settings-files-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const root = realpathSync(scratch);
  const agentDir = join(root, "agent");
  const parent = join(root, "project");
  const cwd = join(parent, "nested");
  const piDir = join(cwd, ".pi");
  mkdirSync(agentDir);
  mkdirSync(cwd, { recursive: true });
  return {
    root,
    agentDir,
    parent,
    cwd,
    piDir,
    userPath: join(agentDir, fileName),
    workspacePath: join(piDir, fileName),
    read: async (overrides = {}) =>
      readSettingsFiles({ agentDir, cwd, projectTrusted: true, ...overrides }),
  };
}

function write(path, contents) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}

function doesNotDiscloseContents(error) {
  assert.ok(
    !inspect(error, { depth: null, maxStringLength: null }).includes(privateMarker),
    "settings diagnostics must not contain the file contents",
  );
  return true;
}

function mockFs(t, methods) {
  const mocks = Object.entries(methods).map(([name, wrap]) =>
    t.mock.method(fs, name, wrap(fs[name])),
  );
  syncBuiltinESMExports();
  t.after(() => {
    for (const mock of mocks) mock.mock.restore();
    syncBuiltinESMExports();
  });
}

for (const badRead of [false, true]) {
  test(`close errors after ${badRead ? "invalid" : "valid"} input refuse without leaks`, async (t) => {
    const f = fixture(t);
    write(f.userPath, privateMarker);
    write(f.workspacePath, badRead ? Buffer.from([0xff]) : privateMarker);
    const opened = [];
    const closed = [];
    mockFs(t, {
      openSync:
        (open) =>
        (...args) => {
          const fd = open(...args);
          opened.push(fd);
          return fd;
        },
      closeSync: (close) => (fd) => {
        closed.push(fd);
        close(fd);
        throw Object.assign(new Error(privateMarker), { code: privateMarker });
      },
    });
    await assert.rejects(f.read(), (error) => {
      doesNotDiscloseContents(error);
      assert.equal(
        error.message,
        badRead
          ? "Cannot read workspace settings: invalid path, unreadable file, or invalid UTF-8; close failed"
          : "Cannot read settings: close failed",
      );
      return true;
    });
    assert.equal(opened.length, 4);
    assert.deepEqual(closed, opened.reverse());
  });
}

test("missing settings are absent and the reader creates nothing", async (t) => {
  const f = fixture(t);
  for (const projectTrusted of [false, true]) {
    assert.deepEqual(await f.read({ projectTrusted }), absent);
  }
  assert.deepEqual(await f.read({ agentDir: join(f.root, "missing-agent") }), absent);
  assert.deepEqual(readdirSync(f.root).sort(), ["agent", "project"]);
  assert.deepEqual(readdirSync(f.agentDir), []);
  assert.deepEqual(readdirSync(f.cwd), []);
});

for (const scope of ["user", "linked user", "workspace"]) {
  test(`a marker blocks an absent ${scope} file until the save is resolved`, async (t) => {
    const f = fixture(t);
    const workspace = scope === "workspace";
    const marker = `${workspace ? f.workspacePath : f.userPath}.saving`;
    write(marker, "");
    const agentDir = scope === "linked user" ? join(f.parent, "agent-alias") : f.agentDir;
    if (scope === "linked user") symlinkSync("../agent", agentDir);
    const wait = t.mock.method(Atomics, "wait", () => "timed-out");
    const read = () => f.read({ agentDir, projectTrusted: workspace });
    await assert.rejects(read(), /If alehouse\.yaml\.saving remains/);
    assert.equal(wait.mock.callCount(), 49, "50 attempts, no wait after the last one");
    assert.equal(readFileSync(marker).length, 0);
    rmSync(marker);
    assert.deepEqual(await read(), absent);
  });
}

test("an untrusted workspace marker is never probed, including through a user alias", async (t) => {
  const f = fixture(t);
  write(`${f.workspacePath}.saving`, "");
  const alias = join(f.root, "alias");
  symlinkSync(f.piDir, alias);
  const probes = [];
  const record =
    (method) =>
    (path, ...args) => {
      if (
        path.startsWith(f.piDir) ||
        path.startsWith(`${alias}/`) ||
        /^\/proc\/self\/fd\/\d+\/(?:\.pi|alehouse\.yaml)/u.test(path)
      )
        probes.push(path);
      return method(path, ...args);
    };
  mockFs(t, { lstatSync: record, openSync: record });
  assert.deepEqual(await f.read({ projectTrusted: false }), absent);
  for (const agentDir of [f.piDir, alias]) {
    await assert.rejects(f.read({ agentDir, projectTrusted: false }), /paths coincide/);
  }
  assert.deepEqual(probes, []);
  t.mock.method(Atomics, "wait", () => "timed-out");
  await assert.rejects(f.read(), /If alehouse\.yaml\.saving remains/);
  assert(
    probes.some((path) => path.endsWith(".saving")),
    "observer sees the trusted marker",
  );
});

test("a user link through a linked .pi cannot alias the withheld workspace file", async (t) => {
  const f = fixture(t);
  const real = join(f.root, "workspace-files");
  write(join(real, fileName), privateMarker);
  symlinkSync(real, f.piDir);
  symlinkSync(fileName, join(real, "alternate.yaml"));
  symlinkSync(join(f.piDir, "alternate.yaml"), f.userPath);
  await assert.rejects(f.read({ projectTrusted: false }), /paths coincide/);
});

test("a user link to a different file does not probe the withheld workspace marker", async (t) => {
  const f = fixture(t);
  const source = join(f.piDir, "alternate.yaml");
  write(source, "user settings");
  symlinkSync(source, f.userPath);
  const marker = `${f.workspacePath}.saving`;
  write(marker, "");
  mockFs(t, {
    lstatSync: (stat) => (path, options) => {
      assert.notEqual(path, marker);
      return stat(path, options);
    },
  });
  assert.deepEqual(await f.read({ projectTrusted: false }), { ...absent, user: "user settings" });
});

for (const scope of ["user", "workspace"]) {
  for (const action of ["finish", "roll back creation"]) {
    test(`a ${scope} save can ${action} between lookup and open`, async (t) => {
      const f = fixture(t);
      const path = f[`${scope}Path`];
      write(path, "partial");
      write(`${path}.saving`, "");
      let changed = false;
      mockFs(t, {
        openSync: (open) => (name, flags) => {
          if (!changed && name.endsWith(`/${fileName}`) && realpathSync(name) === path) {
            changed = true;
            if (action === "finish") write(path, "complete");
            else rmSync(path);
            rmSync(`${path}.saving`);
          }
          return open(name, flags);
        },
      });
      const wait = t.mock.method(Atomics, "wait", () => "timed-out");
      assert.deepEqual(await f.read(), {
        ...absent,
        [scope]: action === "finish" ? "complete" : undefined,
      });
      assert.equal(wait.mock.callCount(), 1);
    });
  }
}

for (const [scope, stage] of [
  ["user", "lookup"],
  ["user", "open"],
  ["user", "marker check"],
  ["workspace", "directory lookup"],
  ["workspace", "directory open"],
  ["workspace", "open"],
]) {
  test(`a first ${scope} save rolled back after ${stage} restarts the whole read`, async (t) => {
    const f = fixture(t);
    const path = f[`${scope}Path`];
    const marker = `${path}.saving`;
    write(path, "part");
    write(marker, "");
    if (scope === "workspace") write(f.userPath, "before");
    const watched = stage.startsWith("directory")
      ? f.piDir
      : stage === "marker check"
        ? marker
        : path;
    let removed = false;
    const rollback = () => {
      removed = true;
      rmSync(path);
      rmSync(marker);
      if (scope === "workspace") {
        fs.rmdirSync(f.piDir);
        write(f.userPath, "after");
      }
    };
    mockFs(t, {
      lstatSync: (stat) => (name, options) => {
        const found = stat(name, options);
        if (!removed && found && !stage.endsWith("open") && realpathSync(name) === watched)
          rollback();
        return found;
      },
      openSync: (open) => (name, flags) => {
        const fd = open(name, flags);
        if (
          !removed &&
          stage.endsWith("open") &&
          fs.readlinkSync(`/proc/self/fd/${fd}`) === watched
        )
          rollback();
        return fd;
      },
    });
    const wait = t.mock.method(Atomics, "wait", () => "timed-out");
    assert.deepEqual(await f.read(), {
      ...absent,
      user: scope === "workspace" ? "after" : undefined,
    });
    assert(removed);
    assert.equal(wait.mock.callCount(), 1);
  });
}

for (const target of ["userPath", "piDir", "workspacePath"]) {
  for (const action of ["move", "replace"]) {
    test(`${action} of an open ${target} is not a creation rollback`, async (t) => {
      const f = fixture(t);
      write(f.userPath, "user");
      write(f.workspacePath, "workspace");
      const path = f[target];
      const other = join(f.root, "other");
      if (target === "piDir") rmSync(f.workspacePath);
      if (action === "replace") {
        if (target === "piDir") mkdirSync(other);
        else write(other, "replacement");
      }
      mockFs(t, {
        openSync: (open) => (name, flags) => {
          const fd = open(name, flags);
          if (fs.readlinkSync(`/proc/self/fd/${fd}`) === path) {
            if (action === "move") fs.renameSync(path, other);
            else fs.renameSync(other, path);
          }
          return fd;
        },
      });
      const wait = t.mock.method(Atomics, "wait", () => "timed-out");
      await assert.rejects(f.read(), /Settings path changed during lookup/);
      assert.equal(wait.mock.callCount(), 0);
    });
  }
}

for (const kind of ["user link", ".pi link", ".pi file"]) {
  test(`a disappearing ${kind} is not a creation rollback`, async (t) => {
    const f = fixture(t);
    const source = join(f.root, "managed.yaml");
    write(source, "user");
    const user = kind === "user link";
    if (user) symlinkSync(source, f.userPath);
    else if (kind === ".pi link") symlinkSync(f.agentDir, f.piDir);
    else write(f.piDir, "not a directory");
    let removed = false;
    mockFs(t, {
      lstatSync: (stat) => (path, options) => {
        const found = stat(path, options);
        if (!removed && (user ? path === source : /^\/proc\/self\/fd\/\d+\/\.pi$/u.test(path))) {
          removed = true;
          rmSync(user ? f.userPath : f.piDir);
        }
        return found;
      },
    });
    const wait = t.mock.method(Atomics, "wait", () => "timed-out");
    await assert.rejects(f.read(), /Cannot read .* settings/);
    assert(removed);
    assert.equal(wait.mock.callCount(), 0);
  });
}

test("deleting an open workspace file and replacing its directory is not a rollback", async (t) => {
  const f = fixture(t);
  write(f.workspacePath, "before");
  let replaced = false;
  mockFs(t, {
    openSync: (open) => (path, flags) => {
      const fd = open(path, flags);
      if (!replaced && fs.readlinkSync(`/proc/self/fd/${fd}`) === f.workspacePath) {
        replaced = true;
        rmSync(f.workspacePath);
        fs.rmdirSync(f.piDir);
        write(f.workspacePath, "after");
      }
      return fd;
    },
  });
  const wait = t.mock.method(Atomics, "wait", () => "timed-out");
  await assert.rejects(f.read(), /Settings path changed during lookup/);
  assert(replaced);
  assert.equal(wait.mock.callCount(), 0);
});

test("a user save during workspace reading restarts both layers", async (t) => {
  const f = fixture(t);
  write(f.userPath, "old");
  write(f.workspacePath, "workspace");
  let changed = false;
  mockFs(t, {
    readSync:
      (read) =>
      (fd, ...args) => {
        if (!changed && fs.readlinkSync(`/proc/self/fd/${fd}`) === f.workspacePath) {
          changed = true;
          write(f.userPath, "new text");
        }
        return read(fd, ...args);
      },
  });
  assert.deepEqual(await f.read(), { user: "new text", workspace: "workspace" });
});

for (const exists of [true, false]) {
  test(`a save starting during ${exists ? "open" : "lookup of an absent file"} retries the read`, async (t) => {
    const f = fixture(t);
    const marker = `${f.userPath}.saving`;
    if (exists) write(f.userPath, "original");
    let started = false;
    mockFs(t, {
      openSync: (open) => (path, flags) => {
        if (!started && path === (exists ? f.userPath : f.cwd)) {
          started = true;
          write(marker, exists ? "original" : "");
          write(f.userPath, "part");
        }
        return open(path, flags);
      },
    });
    const wait = t.mock.method(Atomics, "wait", () => {
      write(f.userPath, "complete");
      rmSync(marker);
      return "timed-out";
    });
    assert.deepEqual(await f.read(), { user: "complete", workspace: undefined });
    assert.equal(wait.mock.callCount(), 1);
  });
}

test("trusted workspace settings come only from the exact cwd", async (t) => {
  const f = fixture(t);
  write(join(f.parent, ".pi", fileName), "version: 1\n");
  assert.deepEqual(await f.read(), absent);
  write(f.workspacePath, "only the exact cwd\n");
  assert.deepEqual(await f.read(), { user: undefined, workspace: "only the exact cwd\n" });
});

test("reads raw UTF-8, including BOM, CRLF, and non-YAML text; an empty file is present", async (t) => {
  const f = fixture(t);
  const user = "\uFEFF[unterminated\r\n\u0000 \uFFFD 한글 🍺\r\n";
  const workspace = "\uFEFF# workspace\r\n";
  write(f.userPath, user);
  write(f.workspacePath, workspace);
  assert.deepEqual(await f.read(), { user, workspace });
  assert.deepEqual(readFileSync(f.userPath), Buffer.from(user));
  assert.deepEqual(readFileSync(f.workspacePath), Buffer.from(workspace));
  write(f.workspacePath, "");
  assert.deepEqual(await f.read(), { user, workspace: "" });
});

test("untrusted calls ignore an unreadable workspace branch and invalid workspace bytes", async (t) => {
  const f = fixture(t);
  const user = "user text\n";
  write(f.userPath, user);
  // A self-loop cannot be traversed, even if the test runs as root.
  symlinkSync(".pi", f.piDir);
  assert.deepEqual(await f.read({ projectTrusted: false }), { user, workspace: undefined });
  await assert.rejects(f.read());
  rmSync(f.piDir);
  write(f.workspacePath, Buffer.from([0xff]));
  assert.deepEqual(await f.read({ projectTrusted: false }), { user, workspace: undefined });
  await assert.rejects(f.read());
});

test("requires an explicit boolean trust decision and absolute input paths", async (t) => {
  const { agentDir, cwd, read } = fixture(t);
  for (const trust of [
    {},
    { projectTrusted: "false" },
    { projectTrusted: 0 },
    { projectTrusted: null },
  ]) {
    await assert.rejects(async () => readSettingsFiles({ agentDir, cwd, ...trust }));
  }
  for (const projectTrusted of [false, true]) {
    await assert.rejects(read({ agentDir: "relative-agent", projectTrusted }));
    await assert.rejects(read({ cwd: "relative-cwd", projectTrusted }));
  }
});

test("trusted workspace lookup rejects a symlinked cwd or cwd ancestor", async (t) => {
  const f = fixture(t);
  write(f.workspacePath, `${privateMarker}\n`);
  const linkedCwd = join(f.root, "linked-cwd");
  const linkedParent = join(f.root, "linked-parent");
  symlinkSync(f.cwd, linkedCwd);
  symlinkSync(f.parent, linkedParent);
  for (const cwd of [linkedCwd, join(linkedParent, "nested")]) {
    await assert.rejects(f.read({ cwd }), doesNotDiscloseContents);
  }
});

test("trusted workspace lookup rejects a symlinked .pi directory", async (t) => {
  const f = fixture(t);
  const outside = join(f.root, "outside");
  write(join(outside, fileName), `${privateMarker}\n`);
  symlinkSync(outside, f.piDir);
  await assert.rejects(f.read(), doesNotDiscloseContents);
});

test("trusted workspace lookup rejects a symlinked settings leaf", async (t) => {
  const f = fixture(t);
  const target = join(f.root, "target.yaml");
  write(target, `${privateMarker}\n`);
  mkdirSync(f.piDir);
  symlinkSync(target, f.workspacePath);
  await assert.rejects(f.read(), doesNotDiscloseContents);
});

test("reads an unambiguous declarative user symlink outside the agent directory", async (t) => {
  const f = fixture(t);
  const target = join(f.root, "declared", fileName);
  const user = "declared UTF-8 text\n";
  write(target, user);
  symlinkSync(target, f.userPath);
  write(f.workspacePath, "independent workspace\n");
  assert.deepEqual(await f.read(), { user, workspace: "independent workspace\n" });
  assert.deepEqual(await f.read({ projectTrusted: false }), { user, workspace: undefined });
});

test("refuses a user link whose interior parent traversal has an ambiguous target", async (t) => {
  const f = fixture(t);
  const redirected = join(f.root, "redirected");
  const child = join(redirected, "child");
  mkdirSync(child, { recursive: true });
  write(join(redirected, "target.yaml"), `${privateMarker} through link`);
  write(join(f.agentDir, "target.yaml"), `${privateMarker} by lexical normalization`);
  symlinkSync(child, join(f.agentDir, "jump"));
  symlinkSync("jump/../target.yaml", f.userPath);
  await assert.rejects(f.read(), doesNotDiscloseContents);
});

test("a leading ../ in a user directory link is valid, even with an absent leaf", async (t) => {
  const f = fixture(t);
  const agentDir = join(f.parent, "agent-alias");
  symlinkSync("../agent", agentDir);
  assert.deepEqual(await f.read({ agentDir }), absent);
  write(f.userPath, "declared through directory\n");
  assert.deepEqual(await f.read({ agentDir }), {
    user: "declared through directory\n",
    workspace: undefined,
  });
});

test("refuses a user symlink that requires a regular file to be a directory", async (t) => {
  const f = fixture(t);
  const target = join(f.root, "target.yaml");
  write(target, `${privateMarker}\n`);
  for (const suffix of ["/", "/."]) {
    symlinkSync(`${target}${suffix}`, f.userPath);
    await assert.rejects(f.read(), doesNotDiscloseContents);
    rmSync(f.userPath);
  }
});

test("a dangling user directory link is not an absent optional file", async (t) => {
  const f = fixture(t);
  const agentDir = join(f.root, "agent-alias");
  symlinkSync(join(f.root, "missing"), agentDir);
  await assert.rejects(f.read({ agentDir }));
});

for (const scope of ["user", "workspace"]) {
  test(`rejects a dangling ${scope} settings leaf`, async (t) => {
    const f = fixture(t);
    const path = f[`${scope}Path`];
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(join(f.root, "missing-target"), path);
    await assert.rejects(f.read());
  });

  test(`rejects a directory at the ${scope} settings leaf`, async (t) => {
    const f = fixture(t);
    mkdirSync(f[`${scope}Path`], { recursive: true });
    await assert.rejects(f.read());
  });

  test(`rejects malformed UTF-8 in ${scope} settings without disclosing file contents`, async (t) => {
    const f = fixture(t);
    write(
      f[`${scope}Path`],
      Buffer.concat([Buffer.from(privateMarker), Buffer.from([0xc3, 0x28])]),
    );
    await assert.rejects(f.read(), doesNotDiscloseContents);
  });
}

test("rejects lexical scope aliases even when the workspace is untrusted or the file is absent", async (t) => {
  const f = fixture(t);
  // Keep a spelling difference in the absolute input instead of pre-normalizing with join().
  const agentDir = `${f.cwd}/./.pi`;
  for (const projectTrusted of [false, true]) {
    await assert.rejects(f.read({ agentDir, projectTrusted }));
  }
});

test("rejects a user symlink to the named workspace settings file", async (t) => {
  const f = fixture(t);
  write(f.workspacePath, `${privateMarker}\n`);
  symlinkSync(f.workspacePath, f.userPath);
  for (const projectTrusted of [false, true]) {
    await assert.rejects(f.read({ projectTrusted }), doesNotDiscloseContents);
  }
});

test("rejects a hard link between user and trusted workspace settings", async (t) => {
  const f = fixture(t);
  write(f.userPath, `${privateMarker}\n`);
  mkdirSync(f.piDir);
  linkSync(f.userPath, f.workspacePath);
  await assert.rejects(f.read(), doesNotDiscloseContents);
});

test("refuses an untrusted user settings file with more than one hard link", async (t) => {
  const f = fixture(t);
  write(f.userPath, `${privateMarker}\n`);
  // Do not rely on knowing the other link's location to rule out a workspace alias.
  linkSync(f.userPath, join(f.root, "other-link.yaml"));
  await assert.rejects(f.read({ projectTrusted: false }), doesNotDiscloseContents);
});

test("rejects a trusted workspace FIFO without waiting for a writer", (t) => {
  const f = fixture(t);
  mkdirSync(f.piDir);
  execFileSync("mkfifo", [f.workspacePath], { timeout: 5_000 });
  const reader = new URL("../../../src/shared/settings-files.mjs", import.meta.url);
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `import assert from "node:assert/strict";
      import { readSettingsFiles } from ${JSON.stringify(reader.href)};
      const [agentDir, cwd] = process.argv.slice(1);
      await assert.rejects(async () => readSettingsFiles({ agentDir, cwd, projectTrusted: true }));`,
      "--",
      f.agentDir,
      f.cwd,
    ],
    { timeout: 5_000, killSignal: "SIGKILL" },
  );
});

test("applies a 1 MiB byte cap to each file independently", async (t) => {
  const f = fixture(t);
  const cap = 1024 * 1024;
  const atLimit = privateMarker + "é".repeat(cap / 2 - privateMarker.length) + privateMarker;
  write(f.userPath, atLimit);
  write(f.workspacePath, atLimit);
  assert.deepEqual(await f.read(), { user: atLimit, workspace: atLimit });
  for (const path of [f.userPath, f.workspacePath]) {
    write(path, `${atLimit}!`);
    await assert.rejects(f.read(), doesNotDiscloseContents);
    write(path, atLimit);
  }
});

test("a file a save is writing is read only once the save ends, never part written", (t) => {
  const f = fixture(t);
  // A save stopped mid-write: the new mode is in, the old presets still follow.
  write(f.userPath, "version: 1\ndelegation:\n  mode: manual\n  # old presets…\n");
  write(`${f.userPath}.saving`, "version: 1\n");
  // Start the other process only once the reader has encountered the marker.
  const complete = "version: 1\ndelegation:\n  mode: manual\n";
  const finish = `
    const { unlinkSync, writeFileSync } = require("node:fs");
    const [path, text] = process.argv.slice(1);
    writeFileSync(path, text);
    unlinkSync(path + ".saving");`;
  t.mock.method(Atomics, "wait", (_array, _index, _value, timeout) => {
    assert(timeout > 0, "give the writer a chance to finish");
    execFileSync(process.execPath, ["-e", finish, "--", f.userPath, complete], { timeout: 5_000 });
    return "timed-out";
  });
  assert.deepEqual(readSettingsFiles({ agentDir: f.agentDir, cwd: f.cwd, projectTrusted: true }), {
    user: complete,
    workspace: undefined,
  });
});

test("unstable metadata exhausts the retry bound without diagnosing a leftover marker", async (t) => {
  const f = fixture(t);
  write(f.userPath, privateMarker);
  let attempts = 0;
  mockFs(t, {
    fstatSync: (stat) => (fd, options) => {
      const result = stat(fd, options);
      if (fs.readlinkSync(`/proc/self/fd/${fd}`) === f.userPath) {
        attempts++;
        result.mtimeNs += 1n;
      }
      return result;
    },
  });
  const wait = t.mock.method(Atomics, "wait", () => "timed-out");
  await assert.rejects(
    f.read(),
    /^Error: Cannot read settings: could not obtain a stable snapshot\. Try again\. If alehouse\.yaml\.saving remains,/,
  );
  assert.equal(attempts, 50);
  assert.equal(wait.mock.callCount(), 49);
  assert.deepEqual(readdirSync(f.agentDir), [fileName]);
});

test("a save that stopped part way leaves its marker, and reading refuses until it is resolved", (t) => {
  const f = fixture(t);
  write(f.workspacePath, "version: 1\n");
  write(join(f.piDir, `${fileName}.saving`), "version: 1\n");
  assert.throws(
    () => readSettingsFiles({ agentDir: f.agentDir, cwd: f.cwd, projectTrusted: true }),
    {
      message:
        "Cannot read settings: could not obtain a stable snapshot. Try again. If alehouse.yaml.saving remains, confirm no save is active and check the settings and marker before removing it; the backup may be incomplete.",
    },
  );
  // Untrusted, the workspace is not read, so its marker does not matter.
  assert.deepEqual(
    readSettingsFiles({ agentDir: f.agentDir, cwd: f.cwd, projectTrusted: false }),
    absent,
  );
});
