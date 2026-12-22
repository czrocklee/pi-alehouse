import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs, {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { readSettingsFiles } from "../../../src/shared/settings-files.mjs";
import {
  SettingsWriteError,
  settingsTarget,
  writeSettingsFile,
} from "../../../src/shared/settings-write.mjs";

const NAME = "alehouse.yaml";
// Permission bits do not stop root; those cases need an ordinary user.
const root = process.getuid?.() === 0;

function fixture(t) {
  const scratch = mkdtempSync(join(tmpdir(), "alehouse-settings-write-"));
  const locked = [];
  t.after(() => {
    for (const path of locked) chmodSync(path, 0o755);
    rmSync(scratch, { recursive: true, force: true });
  });
  const base = realpathSync(scratch);
  const agentDir = join(base, "agent");
  const cwd = join(base, "project");
  mkdirSync(agentDir);
  mkdirSync(cwd);
  return {
    base,
    agentDir,
    cwd,
    user: join(agentDir, NAME),
    workspace: join(cwd, ".pi", NAME),
    location: (projectTrusted = true) => ({ agentDir, cwd, projectTrusted }),
    /** Make a directory read-only until the test ends. */
    readOnly(path) {
      chmodSync(path, 0o555);
      locked.push(path);
    },
  };
}

test("a save writes the user file in place, so it stays the same file, and leaves no lock or copy", (t) => {
  const f = fixture(t);
  writeFileSync(f.user, "version: 1\n# a longer first text\n", { mode: 0o640 });
  chmodSync(f.user, 0o640);
  const before = statSync(f.user);
  const seen = [];
  const reviewed = settingsTarget(f.location(), "user");
  const saved = writeSettingsFile(
    f.location(),
    "user",
    (files) => {
      seen.push(files);
      return "version: 1\n# saved\n";
    },
    reviewed,
  );
  assert.deepEqual(saved, { path: f.user, target: f.user });
  assert.deepEqual(seen, [{ user: "version: 1\n# a longer first text\n", workspace: undefined }]);
  assert.equal(readFileSync(f.user, "utf8"), "version: 1\n# saved\n", "no old tail");
  const after = statSync(f.user);
  assert.deepEqual(
    [after.ino, after.dev, after.uid, after.gid, after.mode],
    [before.ino, before.dev, before.uid, before.gid, before.mode],
    "same inode: owner, group, mode and ACL stay",
  );
  assert.deepEqual(readdirSync(f.agentDir), [NAME]);
});

test("a save keeps the file's ACL", (t) => {
  const f = fixture(t);
  writeFileSync(f.user, "version: 1\n", { mode: 0o640 });
  // A named entry and a closed owning group: a new file would show the group the mask.
  const uid = process.getuid?.() ?? 0;
  const acl = spawnSync("setfacl", ["-m", `u:${uid}:r,g::---`, f.user], { encoding: "utf8" });
  if (acl.error || acl.status !== 0) return t.skip("setfacl or ACLs are unavailable here");
  const read = () =>
    spawnSync("getfacl", ["--omit-header", "--numeric", f.user], { encoding: "utf8" }).stdout;
  const before = read();
  assert.match(before, new RegExp(`user:${uid}:r--\\ngroup::---\\nmask::r--`));
  writeSettingsFile(f.location(), "user", () => "version: 1\n# saved\n");
  assert.equal(read(), before);
});

test("a same-bytes replacement is not the file reviewed for the save", (t) => {
  const f = fixture(t);
  const text = "version: 1\n";
  writeFileSync(f.user, text);
  const reviewed = settingsTarget(f.location(), "user");
  const next = join(f.agentDir, "replacement.yaml");
  writeFileSync(next, text);
  renameSync(next, f.user);
  assert.throws(
    () => writeSettingsFile(f.location(), "user", () => assert.fail("must not update"), reviewed),
    { message: `${f.user} is not the file you reviewed this save for; review it again` },
  );
  assert.equal(readFileSync(f.user, "utf8"), text);
  assert.deepEqual(readdirSync(f.agentDir), [NAME]);
});

test("even a comment-only in-place edit after review needs a new review", (t) => {
  const f = fixture(t);
  writeFileSync(f.user, "version: 1\n# reviewed\n");
  const reviewed = settingsTarget(f.location(), "user");
  const edited = "version: 1\n# changed!\n";
  writeFileSync(f.user, edited);
  assert.throws(
    () => writeSettingsFile(f.location(), "user", () => assert.fail("must not update"), reviewed),
    /settings files changed since you reviewed this save; review it again/,
  );
  assert.equal(readFileSync(f.user, "utf8"), edited);
  assert.deepEqual(readdirSync(f.agentDir), [NAME]);
});

test("a file changed between the read and the write is not overwritten", (t) => {
  const f = fixture(t);
  writeFileSync(f.user, "version: 1\n");
  assert.throws(
    () =>
      writeSettingsFile(f.location(), "user", () => {
        writeFileSync(f.user, "version: 1\n# another writer\n"); // In place, without the lock.
        return "version: 1\n# saved\n";
      }),
    { message: `${f.user} changed during the save; try again` },
  );
  assert.equal(readFileSync(f.user, "utf8"), "version: 1\n# another writer\n");
  assert.deepEqual(readdirSync(f.agentDir), [NAME]);
});

test("a user file that stays missing since review is created", (t) => {
  const f = fixture(t);
  const reviewed = settingsTarget(f.location(), "user");
  writeSettingsFile(
    f.location(),
    "user",
    (files) => {
      assert.equal(files.user, undefined);
      return "version: 1\n";
    },
    reviewed,
  );
  assert.equal(readFileSync(f.user, "utf8"), "version: 1\n");
});

test("a file that appeared since review is not edited", (t) => {
  const f = fixture(t);
  const reviewed = settingsTarget(f.location(), "user");
  writeFileSync(f.user, "version: 1\n");
  assert.throws(
    () => writeSettingsFile(f.location(), "user", () => assert.fail("must not update"), reviewed),
    /is not the file you reviewed this save for; review it again/,
  );
  assert.equal(readFileSync(f.user, "utf8"), "version: 1\n");
});

test("a user link is readable but neither its target nor a same-bytes neighbor is saved", (t) => {
  const f = fixture(t);
  const dotfiles = join(f.base, "dotfiles");
  const host = join(dotfiles, "host.yaml");
  const neighbor = join(dotfiles, NAME);
  const text = "version: 1\n";
  mkdirSync(dotfiles);
  for (const path of [f.user, host, neighbor]) writeFileSync(path, text);
  const reviewed = settingsTarget(f.location(), "user");
  rmSync(f.user);
  symlinkSync(host, f.user);
  assert.equal(readSettingsFiles(f.location()).user, text);
  const refusal = {
    message: `${f.user} is a link; edit the source that manages it (for example, Home Manager configuration), or use a regular file`,
  };
  assert.throws(() => settingsTarget(f.location(), "user"), refusal);
  for (const review of [undefined, reviewed]) {
    assert.throws(
      () => writeSettingsFile(f.location(), "user", () => assert.fail("must not update"), review),
      refusal,
    );
  }
  assert(lstatSync(f.user).isSymbolicLink(), "the link is kept");
  for (const path of [host, neighbor]) assert.equal(readFileSync(path, "utf8"), text);
  assert.deepEqual(readdirSync(dotfiles).sort(), [NAME, "host.yaml"]);
  assert.deepEqual(readdirSync(f.agentDir), [NAME]);
});

test("a destination that cannot be written is an error that names it, and nothing changes", (t) => {
  if (root) return t.skip("root ignores permission bits");
  const f = fixture(t);
  writeFileSync(f.user, "version: 1\n");
  f.readOnly(f.agentDir);
  let called = false;
  assert.throws(
    () =>
      writeSettingsFile(f.location(), "user", () => {
        called = true;
        return "version: 1\n";
      }),
    { message: `Cannot save ${f.user}: ${f.agentDir} is not writable` },
  );
  assert.equal(called, false, "nothing is prepared for a file that cannot be saved");
  chmodSync(f.agentDir, 0o755);
  chmodSync(f.user, 0o444);
  assert.throws(() => writeSettingsFile(f.location(), "user", () => "version: 1\n"), {
    message: `${f.user} is not writable`,
  });
  assert.equal(readFileSync(f.user, "utf8"), "version: 1\n");
  assert.deepEqual(readdirSync(f.agentDir), [NAME]);
});

test("a dangling link or a file with other hard links is refused", (t) => {
  const f = fixture(t);
  symlinkSync(join(f.base, "missing.yaml"), f.user);
  assert.throws(() => writeSettingsFile(f.location(), "user", () => "version: 1\n"), {
    message: `${f.user} is a link; edit the source that manages it (for example, Home Manager configuration), or use a regular file`,
  });
  rmSync(f.user);
  writeFileSync(f.user, "version: 1\n");
  linkSync(f.user, join(f.base, "other.yaml"));
  assert.throws(
    () => writeSettingsFile(f.location(), "user", () => "version: 1\n"),
    /has other hard links; edit it instead/,
  );
});

test("a workspace save needs trust, creates .pi, and never follows a link", (t) => {
  const f = fixture(t);
  assert.throws(
    () => writeSettingsFile(f.location(false), "workspace", () => "version: 1\n"),
    /needs a trusted project/,
  );
  const saved = writeSettingsFile(f.location(), "workspace", (files) => {
    assert.equal(files.workspace, undefined);
    return "version: 1\n# here\n";
  });
  assert.equal(saved.path, f.workspace);
  assert.equal(readFileSync(f.workspace, "utf8"), "version: 1\n# here\n");

  const elsewhere = join(f.base, "elsewhere.yaml");
  writeFileSync(elsewhere, "version: 1\n");
  rmSync(f.workspace);
  symlinkSync(elsewhere, f.workspace);
  assert.throws(
    () => writeSettingsFile(f.location(), "workspace", () => "version: 1\n"),
    /is a link; workspace settings must be a regular file/,
  );
  rmSync(join(f.cwd, ".pi"), { recursive: true });
  symlinkSync(f.base, join(f.cwd, ".pi"));
  assert.throws(
    () => writeSettingsFile(f.location(), "workspace", () => "version: 1\n"),
    /must be a directory, not a link or a file/,
  );
  assert.equal(readFileSync(elsewhere, "utf8"), "version: 1\n");
});

test("a refused update writes nothing and removes what the save created", (t) => {
  const f = fixture(t);
  writeFileSync(f.user, "version: 1\n");
  const refusal = new Error("refused by the writer");
  assert.throws(
    () =>
      writeSettingsFile(f.location(), "user", () => {
        throw refusal;
      }),
    refusal,
  );
  assert.equal(readFileSync(f.user, "utf8"), "version: 1\n");
  assert.deepEqual(readdirSync(f.agentDir), [NAME], "no lock is left");
  assert.throws(() =>
    writeSettingsFile(f.location(), "workspace", () => {
      throw refusal;
    }),
  );
  assert.deepEqual(readdirSync(f.cwd), [], "a .pi it created is removed");
});

test("a held lock refuses a second save without touching the file", (t) => {
  const f = fixture(t);
  writeFileSync(f.user, "version: 1\n");
  writeFileSync(`${f.user}.lock`, "");
  assert.throws(() => writeSettingsFile(f.location(), "user", () => "version: 1\n# lost\n"), {
    message: `Another save holds ${f.user}.lock; if no Pi is saving, delete it and try again`,
  });
  assert.equal(readFileSync(f.user, "utf8"), "version: 1\n");
  assert(lstatSync(`${f.user}.lock`).isFile(), "another writer's lock is not removed");
});

for (const scope of ["user", "workspace"]) {
  test(`a ${scope} save releases its other-layer lock in the moved directory, not its replacement`, (t) => {
    const f = fixture(t);
    const workspaceDir = join(f.cwd, ".pi");
    const otherDir = scope === "user" ? workspaceDir : f.agentDir;
    const saved = scope === "user" ? f.user : f.workspace;
    const moved = join(f.base, "moved-layer");
    const lock = `${NAME}.lock`;
    const before = "version: 1\n";
    const after = `${before}# saved\n`;
    mkdirSync(workspaceDir);
    for (const path of [f.user, f.workspace]) writeFileSync(path, before);
    const reviewed = settingsTarget(f.location(), scope);
    writeSettingsFile(
      f.location(),
      scope,
      () => {
        assert(lstatSync(join(otherDir, lock)).isFile(), "the save holds the other layer's lock");
        renameSync(otherDir, moved);
        mkdirSync(otherDir);
        writeFileSync(join(otherDir, NAME), before);
        writeFileSync(join(otherDir, lock), "another writer\n", { flag: "wx" });
        return after;
      },
      reviewed,
    );
    assert.equal(readFileSync(saved, "utf8"), after);
    assert.equal(readFileSync(join(otherDir, lock), "utf8"), "another writer\n");
    assert.deepEqual(readdirSync(moved), [NAME], "only this save's original lock is released");
    assert.equal(readFileSync(join(moved, NAME), "utf8"), before);
    assert.equal(readFileSync(join(otherDir, NAME), "utf8"), before);
  });
}

test("a save writes only the real file it was reviewed for, through a linked agent directory too", (t) => {
  const f = fixture(t);
  const first = join(f.base, "first");
  const second = join(f.base, "second");
  for (const dir of [first, second]) {
    mkdirSync(dir);
    writeFileSync(join(dir, NAME), "version: 1\n");
  }
  const agentDir = join(f.base, "linked-agent");
  symlinkSync(first, agentDir);
  const location = { agentDir, cwd: f.cwd, projectTrusted: false };
  const reviewed = settingsTarget(location, "user");
  assert.equal(reviewed.path, join(agentDir, NAME));
  assert.equal(reviewed.target, join(first, NAME));
  // The agent directory now names another directory with the same file.
  rmSync(agentDir);
  symlinkSync(second, agentDir);
  assert.throws(
    () => writeSettingsFile(location, "user", () => "version: 1\n# saved\n", reviewed),
    {
      message: `${join(agentDir, NAME)} (at ${join(second, NAME)}) is not the file you reviewed this save for; review it again`,
    },
  );
  assert.equal(readFileSync(join(first, NAME), "utf8"), "version: 1\n");
  assert.equal(readFileSync(join(second, NAME), "utf8"), "version: 1\n");
});

for (const exists of [true, false]) {
  test(`a save ${exists ? "writes" : "creates"} the file in the directory it checked, even if that directory is swapped for a link meanwhile`, (t) => {
    const f = fixture(t);
    const moved = join(f.base, "moved");
    const elsewhere = join(f.base, "elsewhere");
    mkdirSync(elsewhere);
    if (exists) {
      writeFileSync(f.user, "version: 1\n");
      writeFileSync(join(elsewhere, NAME), "version: 1\n");
    }
    writeSettingsFile(f.location(false), "user", () => {
      // After every check: the agent directory now leads somewhere else.
      renameSync(f.agentDir, moved);
      symlinkSync(elsewhere, f.agentDir);
      return "version: 1\n# saved\n";
    });
    assert.equal(readFileSync(join(moved, NAME), "utf8"), "version: 1\n# saved\n");
    assert.deepEqual(readdirSync(moved), [NAME], "no marker or lock is left");
    assert.deepEqual(readdirSync(elsewhere), exists ? [NAME] : []);
    if (exists) assert.equal(readFileSync(join(elsewhere, NAME), "utf8"), "version: 1\n");
  });
}

test("a new file is never written over one that appeared during the save", (t) => {
  const f = fixture(t);
  assert.throws(
    () =>
      writeSettingsFile(f.location(), "user", () => {
        writeFileSync(f.user, "version: 1\n# another writer\n");
        return "version: 1\n# saved\n";
      }),
    { message: `${f.user} appeared during the save; try again` },
  );
  assert.equal(readFileSync(f.user, "utf8"), "version: 1\n# another writer\n");
  assert.deepEqual(readdirSync(f.agentDir), [NAME], "no marker or lock is left");
});

test("a save locks both layers, so a save to one waits for a save to the other", (t) => {
  const f = fixture(t);
  writeFileSync(f.user, "version: 1\n");
  mkdirSync(join(f.cwd, ".pi"));
  writeFileSync(f.workspace, "version: 1\n");
  writeFileSync(`${f.workspace}.lock`, "");
  assert.throws(() => writeSettingsFile(f.location(), "user", () => "version: 1\n# saved\n"), {
    message: `Another save holds ${f.workspace}.lock; if no Pi is saving, delete it and try again`,
  });
  rmSync(`${f.workspace}.lock`);
  writeFileSync(`${f.user}.lock`, "");
  assert.throws(() => writeSettingsFile(f.location(), "workspace", () => "version: 1\n# saved\n"), {
    message: `Another save holds ${f.user}.lock; if no Pi is saving, delete it and try again`,
  });
  assert.equal(readFileSync(f.user, "utf8"), "version: 1\n");
  assert.equal(readFileSync(f.workspace, "utf8"), "version: 1\n");
  // Untrusted, the workspace layer is neither read nor locked.
  rmSync(`${f.user}.lock`);
  writeFileSync(`${f.workspace}.lock`, "");
  writeSettingsFile(f.location(false), "user", () => "version: 1\n# saved\n");
  assert.equal(readFileSync(f.user, "utf8"), "version: 1\n# saved\n");
});

test("a user review and save do not inspect an untrusted workspace's linked .pi", (t) => {
  const f = fixture(t);
  const elsewhere = join(f.base, "elsewhere");
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, NAME), "invalid workspace YAML: [\n");
  symlinkSync(elsewhere, join(f.cwd, ".pi"));
  const reviewed = settingsTarget(f.location(false), "user");
  assert.equal(reviewed.files.workspace, undefined);
  writeSettingsFile(f.location(false), "user", () => "version: 1\n# saved\n", reviewed);
  assert.equal(readFileSync(f.user, "utf8"), "version: 1\n# saved\n");
  assert.deepEqual(readdirSync(elsewhere), [NAME]);
});

const previous = "\uFEFFversion: 1\r\n# original 界\r\n";
const next = "version: 1\n# saved 🍺\n";
const fdPath = (fd) => fs.readlinkSync(`/proc/self/fd/${fd}`);
const ioError = (code) => Object.assign(new Error(code), { code });

function withFs(t, overrides, run) {
  const mocks = Object.entries(overrides).map(([name, wrap]) =>
    t.mock.method(fs, name, wrap(fs[name])),
  );
  syncBuiltinESMExports();
  try {
    run();
  } finally {
    for (const mock of mocks) mock.mock.restore();
    syncBuiltinESMExports();
  }
}

test("neither reviewing nor saving probes an untrusted workspace through an agent directory alias", (t) => {
  const f = fixture(t);
  const pi = join(f.cwd, ".pi");
  const alias = join(f.base, "alias");
  symlinkSync(f.agentDir, pi);
  symlinkSync(pi, alias);
  const touched = [];
  const observe =
    (call) =>
    (path, ...args) => {
      if (path === pi || path.endsWith(`/${NAME}`) || path.endsWith(`/${NAME}.lock`))
        touched.push(path);
      return call(path, ...args);
    };
  withFs(t, { lstatSync: observe, openSync: observe }, () => {
    for (const agentDir of [pi, alias]) {
      const location = { ...f.location(false), agentDir };
      assert.throws(() => settingsTarget(location, "user"), /paths coincide/);
      assert.throws(() => writeSettingsFile(location, "user", () => next), /paths coincide/);
    }
  });
  assert.deepEqual(touched, []);
  assert.deepEqual(readdirSync(f.agentDir), []);
});

test("a user review or save cannot follow a nested directory alias back to the workspace", (t) => {
  const f = fixture(t);
  const dir = dirname(f.workspace);
  symlinkSync(f.agentDir, dir);
  symlinkSync(".", join(f.agentDir, "alias"));
  const location = { ...f.location(false), agentDir: join(dir, "alias") };
  assert.throws(() => settingsTarget(location, "user"), /paths coincide/);
  assert.throws(() => writeSettingsFile(location, "user", () => next), /paths coincide/);
  assert.deepEqual(readdirSync(f.agentDir), ["alias"]);
});

function recovery(t, scope, exists = true) {
  const f = fixture(t);
  const location = f.location();
  const path = f[scope];
  const other = scope === "user" ? "workspace" : "user";
  mkdirSync(join(f.cwd, ".pi"));
  writeFileSync(f[other], "version: 1\n# other\n");
  if (exists) writeFileSync(path, previous);
  const reviewed = settingsTarget(location, scope);
  const otherFile = settingsTarget(location, other).file;
  return {
    ...f,
    path,
    other,
    marker: `${path}.saving`,
    save: (update = () => next) => writeSettingsFile(location, scope, update, reviewed),
    check(text, remainingLock) {
      assert.deepEqual(readSettingsFiles(location), { ...reviewed.files, [scope]: text });
      if (text !== undefined) assert.deepEqual(readFileSync(path), Buffer.from(text));
      if (exists) assert.deepEqual(settingsTarget(location, scope).file, reviewed.file);
      assert.deepEqual(settingsTarget(location, other).file, otherFile);
      for (const layer of [scope, other]) {
        const names = layer === scope && text === undefined ? [] : [NAME];
        if (remainingLock === layer) names.push(`${NAME}.lock`);
        assert.deepEqual(readdirSync(dirname(f[layer])).sort(), names);
      }
    },
  };
}

for (const scope of ["user", "workspace"]) {
  for (const [stage, outcome] of [
    ["backup", "target unchanged"],
    ["existing file", "previous text restored"],
    ["new file", "new file removed"],
  ]) {
    test(`${scope} ${stage}: a zero-byte write stops at the first stalled offset`, (t) => {
      const f = recovery(t, scope, stage !== "new file");
      const path = stage === "backup" ? f.marker : f.path;
      const offsets = [];
      const writeSync = (write) => (fd, buffer, offset, length, position) => {
        if (fdPath(fd) === path) {
          offsets.push(position);
          if (offsets.length === 1) return write(fd, buffer, offset, 2, position);
          if (offsets.length === 2) return 0; // A retry would succeed, not hang this test.
        }
        return write(fd, buffer, offset, length, position);
      };
      withFs(t, { writeSync }, () => {
        assert.throws(f.save, {
          message: `Cannot save ${f.path} (write made no progress); ${outcome}`,
        });
      });
      assert.deepEqual(offsets, stage === "existing file" ? [0, 2, 0] : [0, 2]);
      f.check(stage === "new file" ? undefined : previous);
    });
  }

  for (const layer of ["user", "workspace"]) {
    test(`${scope} save refuses a replaced ${layer} lock and leaves it in place`, (t) => {
      const f = recovery(t, scope);
      const lock = `${f[layer]}.lock`;
      const replacement = join(f.base, "other-lock");
      writeFileSync(replacement, "another writer\n");
      const owner = statSync(replacement).ino;
      const replace = () => {
        renameSync(replacement, lock);
        return next;
      };
      assert.throws(() => f.save(replace), { message: `Cannot save ${f.path}: lost lock ${lock}` });
      assert.equal(statSync(lock).ino, owner);
      assert.equal(readFileSync(lock, "utf8"), "another writer\n");
      f.check(previous, layer);
    });
  }
}

// Select the writer's descriptor, not a reader opening the same name. Only
// the first operation fails so an in-place rollback can reuse the descriptor.
function failOnce(method, suffix) {
  let writing;
  const openSync = (open) => (path, flags, mode) => {
    const match = path.endsWith(suffix) && flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR);
    if (match && method === "openSync") throw ioError("EIO");
    const fd = open(path, flags, mode);
    if (match) writing = fd;
    return fd;
  };
  if (method === "openSync") return { openSync };
  const fail =
    (call) =>
    (fd, ...args) => {
      if (fd !== writing) return call(fd, ...args);
      writing = undefined;
      if (method === "closeSync") call(fd);
      if (method === "writeSync") call(fd, args[0], 0, 3, 0);
      throw ioError("EIO");
    };
  return { openSync, [method]: fail };
}

for (const scope of ["user", "workspace"]) {
  for (const exists of [true, false]) {
    const target = `${scope} ${exists ? "existing" : "new"} target`;
    const rollback = exists ? "previous text restored" : "new file removed";
    test(`${target}: short writes finish under both locks without admitting a second writer`, (t) => {
      const f = recovery(t, scope, exists);
      const owners = () => [f.user, f.workspace].map((path) => statSync(`${path}.lock`).ino);
      let checked = false;
      const writeSync = (write) => (fd, buffer, offset, length, position) => {
        const count = write(fd, buffer, offset, Math.min(2, length), position);
        if (fdPath(fd) === f.path && !checked) {
          checked = true;
          assert.deepEqual(readFileSync(f.marker), Buffer.from(exists ? previous : ""));
          const held = owners();
          assert.throws(
            () => writeSettingsFile(f.location(), f.other, () => assert.fail("second writer")),
            /Another save holds/,
          );
          assert.deepEqual(owners(), held);
        }
        return count;
      };
      withFs(t, { writeSync }, () => assert.deepEqual(f.save(), { path: f.path, target: f.path }));
      assert(checked);
      f.check(next);
    });

    for (const backup of [true, false]) {
      const file = backup ? `${target} backup` : target;
      for (const method of ["openSync", "writeSync", "ftruncateSync", "fsyncSync", "closeSync"]) {
        if (backup && !exists && method === "writeSync") continue; // Empty marker.
        test(`${file}: ${method} failure reports the actual disk outcome`, (t) => {
          const f = recovery(t, scope, exists);
          const suffix = backup ? `/${NAME}.saving` : `/${NAME}`;
          const committed = !backup && exists && method === "closeSync";
          withFs(t, failOnce(method, suffix), () => {
            if (committed) {
              assert.equal(f.save().cleanupWarning, `Saved ${f.path}, but close failed (EIO)`);
              return;
            }
            const reason = method === "closeSync" ? ": close failed (EIO)" : " (EIO)";
            let outcome = backup ? "; target unchanged" : `; ${rollback}`;
            if (method === "openSync")
              outcome = backup || exists ? "" : "; target unchanged by this save";
            assert.throws(f.save, { message: `Cannot save ${f.path}${reason}${outcome}` });
          });
          f.check(committed ? next : exists ? previous : undefined);
        });
      }
    }
  }
}

function secondAgent(f, linked) {
  const agentDir = join(f.base, "other");
  mkdirSync(agentDir);
  if (linked) symlinkSync(f.user, join(agentDir, NAME));
  return { ...f.location(), agentDir };
}

test("a workspace review still needs the same user bytes behind a final user link", (t) => {
  const f = fixture(t);
  mkdirSync(dirname(f.workspace));
  writeFileSync(f.workspace, previous);
  writeFileSync(f.user, "version: 1\n# other\n");
  const other = secondAgent(f, true);
  const reviewed = settingsTarget(other, "workspace");
  const update = () => {
    writeFileSync(f.user, next); // An editor that doesn't participate in locking.
    return next;
  };
  assert.throws(() => writeSettingsFile(other, "workspace", update, reviewed), /review it again/);
  assert.deepEqual(readSettingsFiles(other), { user: next, workspace: previous });
  assert.deepEqual(readdirSync(f.agentDir), [NAME]);
});

test("a workspace save holds the linked user source lock through commit in another project", (t) => {
  const f = fixture(t);
  writeFileSync(f.user, previous);
  const other = { ...secondAgent(f, true), cwd: join(f.base, "second-project") };
  mkdirSync(other.cwd);
  const user = settingsTarget(f.location(), "user");
  const workspace = settingsTarget(other, "workspace");
  const saveUser = () => writeSettingsFile(f.location(), "user", () => next, user);
  let conflict;
  const openSync = (open) => (path, flags, mode) => {
    // After the last byte check, before the workspace backup is even open.
    if (
      path.endsWith(`/${NAME}.saving`) &&
      realpathSync(dirname(path)) === dirname(workspace.path)
    ) {
      try {
        saveUser();
        conflict = "saved";
      } catch (error) {
        conflict = error.message;
      }
    }
    return open(path, flags, mode);
  };
  withFs(t, { openSync }, () => writeSettingsFile(other, "workspace", () => next, workspace));
  assert.equal(
    conflict,
    `Another save holds ${f.user}.lock; if no Pi is saving, delete it and try again`,
  );
  assert.deepEqual(readSettingsFiles(other), { user: previous, workspace: next });
  assert.deepEqual(readdirSync(f.agentDir), [NAME]);
  assert.deepEqual(readdirSync(other.agentDir), [NAME]);
  assert.deepEqual(readdirSync(dirname(workspace.path)), [NAME]);
  assert.equal(saveUser().target, f.user, "the same writer can proceed after release");
});

test("a redirected user link cannot select a new lock directory after workspace review", (t) => {
  const f = fixture(t);
  writeFileSync(f.user, previous);
  const other = secondAgent(f, true);
  const reviewed = settingsTarget(other, "workspace");
  const replacement = join(f.base, "unreviewed");
  mkdirSync(replacement);
  writeFileSync(join(replacement, NAME), previous);
  const alias = join(other.agentDir, NAME);
  rmSync(alias);
  symlinkSync(join(replacement, NAME), alias);
  const locks = [];
  const openSync = (open) => (path, flags, mode) => {
    if (path.endsWith(".lock")) locks.push(realpathSync(dirname(path)));
    return open(path, flags, mode);
  };
  const save = () => writeSettingsFile(other, "workspace", () => next, reviewed);
  withFs(t, { openSync }, () => {
    assert.throws(save, /review it again/);
    rmSync(alias);
    writeFileSync(alias, previous);
    assert.throws(save, /review it again/);
  });
  assert.deepEqual(locks, []);
  assert.deepEqual(readdirSync(f.cwd), []);
  assert.deepEqual(readSettingsFiles(other), { user: previous, workspace: undefined });
});

test("workspace saves do not lock arbitrary linked files or their same-directory settings", (t) => {
  const f = fixture(t);
  const host = join(f.agentDir, "managed.yaml");
  writeFileSync(host, previous);
  writeFileSync(f.user, "unrelated");
  const other = secondAgent(f, false);
  symlinkSync(host, join(other.agentDir, NAME));
  const reviewed = settingsTarget(other, "workspace");
  const update = () => {
    assert.deepEqual(readdirSync(f.agentDir).sort(), [NAME, "managed.yaml"]);
    assert.deepEqual(readdirSync(other.agentDir), [NAME]);
    return next;
  };
  writeSettingsFile(other, "workspace", update, reviewed);
  assert.deepEqual(readSettingsFiles(other), { user: previous, workspace: next });
});

test("a workspace save respects an active save at the source of a linked user layer", (t) => {
  const f = fixture(t);
  writeFileSync(f.user, previous);
  const other = secondAgent(f, true);
  const workspace = settingsTarget(other, "workspace");
  writeSettingsFile(f.location(), "user", () => {
    assert.throws(
      () => writeSettingsFile(other, "workspace", () => next, workspace),
      /Another save holds/,
    );
    return next;
  });
  assert.deepEqual(readdirSync(f.cwd), []);
  assert.deepEqual(readSettingsFiles(other), { user: next, workspace: undefined });
});

test("a read-only linked source still respects a lock but needs no new lock", (t) => {
  if (root) return t.skip("root ignores permission bits");
  const f = fixture(t);
  writeFileSync(f.user, previous);
  const other = secondAgent(f, true);
  const reviewed = settingsTarget(other, "workspace");
  const save = () => writeSettingsFile(other, "workspace", () => next, reviewed);
  writeFileSync(`${f.user}.lock`, "held");
  f.readOnly(f.agentDir);
  assert.throws(save, /Another save holds/);
  assert.deepEqual(readdirSync(f.cwd), []);
  assert.equal(readFileSync(`${f.user}.lock`, "utf8"), "held");
  chmodSync(f.agentDir, 0o755);
  rmSync(`${f.user}.lock`);
  f.readOnly(f.agentDir);
  save();
  assert.deepEqual(readSettingsFiles(other), { user: previous, workspace: next });
});

test("a new workspace layer cannot silently override a user save prepared without it", (t) => {
  const f = fixture(t);
  writeFileSync(f.user, previous);
  const other = secondAgent(f, false);
  const user = settingsTarget(f.location(), "user");
  const workspace = settingsTarget(other, "workspace");
  const update = () => {
    writeSettingsFile(other, "workspace", () => next, workspace);
    return next;
  };
  assert.throws(() => writeSettingsFile(f.location(), "user", update, user), /review it again/);
  assert.deepEqual(readSettingsFiles(f.location()), { user: previous, workspace: next });
});

test("a failed access check cannot bypass the user lock shared by two projects", (t) => {
  const f = recovery(t, "user");
  const cwd = join(f.base, "second");
  mkdirSync(cwd);
  const second = { ...f.location(), cwd };
  const reviewed = settingsTarget(second, "workspace");
  const save = () => writeSettingsFile(second, "workspace", () => next, reviewed);
  f.save(() => {
    assert.throws(save, /Another save holds/);
    for (const code of ["EIO", "EPERM"]) {
      const accessSync = (access) => (path, mode) => {
        if (path === f.agentDir) throw ioError(code);
        return access(path, mode);
      };
      withFs(t, { accessSync }, () => {
        assert.throws(save, { message: `Cannot check write access to ${f.agentDir} (${code})` });
      });
    }
    assert.deepEqual(readdirSync(cwd), []);
    return next;
  });
  f.check(next);
});

for (const action of ["replace", "verify", "remove"]) {
  test(`lock cleanup after commit: ${action} failure leaves the lock and reports the save`, (t) => {
    const f = recovery(t, "user");
    const lock = `${f.workspace}.lock`;
    const replace = action === "replace";
    const replacement = join(f.base, "other-lock");
    if (replace) writeFileSync(replacement, "another writer\n");
    let committed = false;
    const overrides = {
      fsyncSync: (sync) => (fd) => {
        sync(fd);
        if (fdPath(fd) !== f.path) return;
        committed = true;
        if (replace) renameSync(replacement, lock);
      },
      [action === "verify" ? "lstatSync" : "unlinkSync"]:
        (call) =>
        (path, ...args) => {
          if (committed && !replace && path.endsWith(".lock") && realpathSync(path) === lock)
            throw ioError("EACCES");
          return call(path, ...args);
        },
    };
    withFs(t, overrides, () => {
      const issue = replace ? `lost lock ${lock}` : `could not release ${lock} (EACCES)`;
      assert.deepEqual(f.save(), {
        path: f.path,
        target: f.path,
        cleanupWarning: `Saved ${f.path}, but ${issue}`,
      });
    });
    assert.equal(readFileSync(lock, "utf8"), replace ? "another writer\n" : "");
    f.check(next, "workspace");
  });
}

function refuseEdit() {
  throw new Error("Edit refused");
}

test("a refused update reports both a lock release failure and the original reason", (t) => {
  const f = recovery(t, "workspace");
  const unlinkSync = (unlink) => (path) => {
    if (realpathSync(path) === `${f.user}.lock`) throw ioError("EBUSY");
    unlink(path);
  };
  const refusal = new TypeError("Edit refused");
  const update = () => {
    throw refusal;
  };
  withFs(t, { unlinkSync }, () => {
    assert.throws(
      () => f.save(update),
      (error) => {
        assert(error instanceof SettingsWriteError);
        assert.equal(error.message, `Edit refused; could not release ${f.user}.lock (EBUSY)`);
        assert.equal(error.cause, refusal);
        return true;
      },
    );
  });
  f.check(previous, "user");
});

for (const stage of ["create", "verify"]) {
  test(`first workspace save: failure to ${stage} .pi reports what was created`, (t) => {
    const f = fixture(t);
    const dir = dirname(f.workspace);
    const reviewed = settingsTarget(f.location(), "workspace");
    const fault = ioError("EIO");
    const mkdirSync = (mkdir) => (path) => {
      if (stage === "create") throw fault;
      mkdir(path);
    };
    const lstatSync = (stat) => (path, options) => {
      const found = stat(path, options);
      if (path === dir && found) throw fault;
      return found;
    };
    withFs(t, { mkdirSync, lstatSync }, () => {
      assert.throws(() => writeSettingsFile(f.location(), "workspace", refuseEdit, reviewed), {
        message:
          stage === "create"
            ? `Cannot create ${dir} (EIO)`
            : `Created ${dir}, but could not verify it (EIO); the directory was not removed`,
        cause: fault,
      });
    });
    assert.deepEqual(readdirSync(f.agentDir), []);
    assert.deepEqual(readdirSync(f.cwd), stage === "create" ? [] : [".pi"]);
    if (stage === "verify") assert.deepEqual(readdirSync(dir), []);
  });
}

test("first workspace save stops if the newly created directory is already gone", (t) => {
  const f = fixture(t);
  const dir = dirname(f.workspace);
  const mkdirSync = (mkdir) => (path) => {
    mkdir(path);
    fs.rmdirSync(path);
  };
  withFs(t, { mkdirSync }, () => {
    assert.throws(() => writeSettingsFile(f.location(), "workspace", refuseEdit), {
      message: `Created ${dir}, but it is no longer a directory at that path`,
    });
  });
  assert.deepEqual(readdirSync(f.cwd), []);
});

test("a refused save never removes a replacement workspace directory", (t) => {
  const f = fixture(t);
  const dir = dirname(f.workspace);
  const moved = join(f.base, "moved");
  const update = () => {
    renameSync(dir, moved);
    mkdirSync(dir);
    refuseEdit();
  };
  assert.throws(() => writeSettingsFile(f.location(), "workspace", update), /Edit refused/);
  assert.deepEqual(readdirSync(moved), []);
  assert.deepEqual(readdirSync(dir), []);
});

test("a failed cleanup of a newly created workspace directory does not hide the refusal", (t) => {
  const f = fixture(t);
  const dir = join(f.cwd, ".pi");
  const rmdirSync = () => () => {
    throw ioError("EIO");
  };
  withFs(t, { rmdirSync }, () => {
    assert.throws(() => writeSettingsFile(f.location(), "workspace", refuseEdit), {
      message: `Edit refused; could not remove ${dir} (EIO)`,
    });
  });
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(readSettingsFiles(f.location()).workspace, undefined);
});

function assertFailedSave(t, f, path, message, afterPartialWrite, overrides = {}) {
  const writeSync = (write) => (fd, buffer, offset, length, position) => {
    if (fdPath(fd) !== path) return write(fd, buffer, offset, length, position);
    write(fd, buffer, offset, 1, position);
    afterPartialWrite?.();
    throw ioError("ENOSPC");
  };
  withFs(t, { writeSync, ...overrides }, () => {
    assert.throws(() => writeSettingsFile(f.location(), "user", () => "changed"), { message });
  });
}

test("a partial backup failure removes its marker and leaves settings readable", (t) => {
  const f = fixture(t);
  const original = "version: 1\n";
  writeFileSync(f.user, original);
  assertFailedSave(t, f, `${f.user}.saving`, `Cannot save ${f.user} (ENOSPC); target unchanged`);
  assert.deepEqual(readdirSync(f.agentDir), [NAME]);
  assert.equal(readFileSync(f.user, "utf8"), original);
  assert.equal(readSettingsFiles(f.location()).user, original);
});

test("a partial backup failure keeps a replacement marker", (t) => {
  const f = fixture(t);
  const original = "version: 1\n";
  const marker = `${f.user}.saving`;
  const replacement = join(f.base, "replacement");
  writeFileSync(f.user, original);
  writeFileSync(replacement, "other backup");
  assertFailedSave(
    t,
    f,
    marker,
    `Cannot save ${f.user} (ENOSPC); target unchanged, but could not verify ${marker}; the backup may be incomplete`,
    () => renameSync(replacement, marker),
  );
  assert.equal(readFileSync(f.user, "utf8"), original);
  assert.equal(readFileSync(marker, "utf8"), "other backup");
});

test("a marker that appears before the backup is opened is not removed", (t) => {
  const f = fixture(t);
  const marker = `${f.user}.saving`;
  assert.throws(
    () =>
      writeSettingsFile(f.location(), "user", () => {
        writeFileSync(marker, "other backup");
        return "changed";
      }),
    /marker already exists/,
  );
  assert.equal(readFileSync(marker, "utf8"), "other backup");
  assert.deepEqual(readdirSync(f.agentDir), [`${NAME}.saving`]);
});

test("a failed target write and rollback keep the complete backup for recovery", (t) => {
  const f = fixture(t);
  const original = "version: 1\n";
  writeFileSync(f.user, original);
  assertFailedSave(
    t,
    f,
    f.user,
    `Cannot save ${f.user} (ENOSPC); rollback failed (ENOSPC); its previous text is in ${f.user}.saving`,
  );
  // The failed rollback still overwrote the first byte of "changed" with the original one.
  assert.equal(readFileSync(f.user, "utf8"), original);
  assert.equal(readFileSync(`${f.user}.saving`, "utf8"), original);
});

test("a retained user marker blocks partial bytes moved behind a final symlink", (t) => {
  const f = fixture(t);
  const original = "version: 1\n";
  writeFileSync(f.user, original);
  const moved = join(f.base, "managed.yaml");
  assertFailedSave(
    t,
    f,
    f.user,
    `Cannot save ${f.user} (ENOSPC); not rolled back (target changed); check the settings and ${f.user}.saving`,
    () => {
      renameSync(f.user, moved);
      symlinkSync(moved, f.user);
    },
  );
  assert.equal(readFileSync(moved, "utf8"), "cersion: 1\n");
  assert.equal(readFileSync(`${f.user}.saving`, "utf8"), original);
  t.mock.method(Atomics, "wait", () => "timed-out");
  assert.throws(() => readSettingsFiles(f.location()), /If alehouse\.yaml\.saving remains/);
});

test("a rollback uses the identity already checked on the open file", (t) => {
  const f = recovery(t, "user");
  let partial = false;
  const overrides = {
    writeSync:
      (write) =>
      (fd, buffer, ...args) => {
        if (partial || fdPath(fd) !== f.path) return write(fd, buffer, ...args);
        write(fd, buffer, 0, 3, 0);
        partial = true;
        throw ioError("ENOSPC");
      },
    fstatSync: (stat) => (fd, options) => {
      if (partial && fdPath(fd) === f.path) throw ioError("EIO");
      return stat(fd, options);
    },
  };
  withFs(t, overrides, () => assert.throws(f.save, /ENOSPC.*previous text restored/));
  f.check(previous);
});

for (const stage of ["commit", "before rollback", "during rollback"]) {
  for (const exists of [true, false]) {
    if (!exists && stage === "during rollback") continue; // A new file is unlinked, not rewritten.
    test(`${exists ? "existing" : "new"} target: ${stage} detects a replacement without removing it`, (t) => {
      const f = recovery(t, "workspace", exists);
      const other = join(f.base, "other");
      writeFileSync(other, "another editor\n");
      const owner = statSync(other).ino;
      let syncs = 0;
      const fsyncSync = (sync) => (fd) => {
        sync(fd);
        if (fdPath(fd) !== f.path) return;
        syncs++;
        if (stage !== "during rollback" || syncs === 2) renameSync(other, f.path);
        if (stage !== "commit" && syncs === 1) throw ioError("EIO");
      };
      withFs(t, { fsyncSync }, () => {
        const reason = {
          commit: `Cannot confirm save of ${f.path}`,
          "before rollback": `Cannot save ${f.path} (EIO); not rolled back`,
          "during rollback": `Cannot save ${f.path} (EIO); cannot confirm rollback`,
        }[stage];
        assert.throws(f.save, {
          message: `${reason} (target changed); check the settings and ${f.marker}`,
        });
      });
      assert.equal(statSync(f.path).ino, owner);
      assert.equal(readFileSync(f.path, "utf8"), "another editor\n");
      assert.deepEqual(readFileSync(f.marker), Buffer.from(exists ? previous : ""));
      assert.deepEqual(readdirSync(f.agentDir), [NAME]);
      assert.deepEqual(readdirSync(join(f.cwd, ".pi")).sort(), [NAME, `${NAME}.saving`]);
      t.mock.method(Atomics, "wait", () => "timed-out");
      assert.throws(() => readSettingsFiles(f.location()), /If alehouse\.yaml\.saving remains/);
    });
  }
}

for (const size of [1, Buffer.byteLength(previous)]) {
  test(`a stalled rollback cannot recommend an altered ${size}-byte backup at the original inode`, (t) => {
    const f = recovery(t, "workspace");
    let calls = 0;
    const writeSync =
      (write) =>
      (fd, buffer, ...args) => {
        if (fdPath(fd) !== f.path) return write(fd, buffer, ...args);
        calls++;
        if (calls === 1) {
          write(fd, buffer, 0, 3, 0);
          writeFileSync(f.marker, Buffer.alloc(size));
          throw ioError("ENOSPC");
        }
        if (calls === 2) return 0;
        throw ioError("EIO");
      };
    withFs(t, { writeSync }, () => {
      assert.throws(f.save, {
        message: `Cannot save ${f.path} (ENOSPC); rollback failed (write made no progress); could not verify ${f.marker}`,
      });
    });
    assert.equal(calls, 2);
    assert.deepEqual(readFileSync(f.marker), Buffer.alloc(size));
    assert.deepEqual(
      readFileSync(f.path),
      Buffer.concat([Buffer.from("ver"), Buffer.from(previous).subarray(3)]),
    );
  });
}

for (const stage of ["backup", "new file", "cleanup"]) {
  test(`a ${stage} directory sync failure reports the correct save outcome`, (t) => {
    const f = recovery(t, "workspace", stage !== "new file");
    const dir = dirname(f.path);
    let calls = 0;
    const fsyncSync = (sync) => (fd) => {
      if (fdPath(fd) === dir && ++calls === (stage === "backup" ? 1 : 2)) throw ioError("EIO");
      sync(fd);
    };
    withFs(t, { fsyncSync }, () => {
      const issue = `could not sync ${dir} (EIO)`;
      if (stage === "cleanup")
        assert.equal(f.save().cleanupWarning, `Saved ${f.path}, but ${issue}`);
      else
        assert.throws(f.save, {
          message: `Cannot save ${f.path}: ${issue}; ${stage === "backup" ? "target unchanged" : "new file removed"}`,
        });
    });
    f.check(stage === "cleanup" ? next : stage === "backup" ? previous : undefined);
  });
}

for (const stage of ["commit", "write failure", "close failure"]) {
  test(`new file ${stage}: keep the inode open through verification and removal`, (t) => {
    const f = recovery(t, "workspace", false);
    const held = new Set();
    const checks = [];
    let writer;
    const openSync = (open) => (path, flags, mode) => {
      const fd = open(path, flags, mode);
      if (fdPath(fd) === f.path) {
        held.add(fd);
        if (flags & fs.constants.O_CREAT) writer = fd;
      }
      return fd;
    };
    const closeSync = (close) => (fd) => {
      close(fd);
      if (held.delete(fd) && fd === writer && stage === "close failure") throw ioError("EIO");
    };
    const writeSync =
      (write) =>
      (fd, ...args) => {
        if (fd === writer && stage === "write failure") throw ioError("ENOSPC");
        return write(fd, ...args);
      };
    const observe =
      (call) =>
      (path, ...args) => {
        if (writer !== undefined && path.endsWith(`/${NAME}`)) {
          const inode = statSync(path).ino;
          checks.push([...held].some((fd) => fs.fstatSync(fd).ino === inode));
        }
        return call(path, ...args);
      };
    withFs(t, { openSync, closeSync, writeSync, lstatSync: observe, unlinkSync: observe }, () => {
      if (stage === "commit") assert.deepEqual(f.save(), { path: f.path, target: f.path });
      else assert.throws(f.save, /new file removed/);
    });
    assert.deepEqual(checks, stage === "commit" ? [true] : [true, true]);
    assert.equal(held.size, 0);
    f.check(stage === "commit" ? next : undefined);
  });
}

for (const failure of ["open", "close"]) {
  test(`new file identity descriptor ${failure} failure respects the commit boundary`, (t) => {
    const f = recovery(t, "user", false);
    let pin;
    const openSync = (open) => (path, flags, mode) => {
      if (!/^\/proc\/self\/fd\/\d+$/u.test(path) || realpathSync(path) !== f.path)
        return open(path, flags, mode);
      if (failure === "open") throw ioError("EMFILE");
      pin = open(path, flags, mode);
      return pin;
    };
    const closeSync = (close) => (fd) => {
      close(fd);
      if (fd === pin) throw ioError("EIO");
    };
    withFs(t, { openSync, closeSync }, () => {
      if (failure === "open")
        assert.throws(f.save, { message: `Cannot save ${f.path} (EMFILE); new file removed` });
      else assert.equal(f.save().cleanupWarning, `Saved ${f.path}, but close failed (EIO)`);
    });
    f.check(failure === "open" ? undefined : next);
  });
}

test("a failed first stat of a new file keeps the unverified target and its marker", (t) => {
  const f = recovery(t, "user", false);
  const fstatSync = (stat) => (fd, options) => {
    if (fdPath(fd) === f.path) throw ioError("EIO");
    return stat(fd, options);
  };
  withFs(t, { fstatSync }, () => {
    assert.throws(f.save, {
      message: `Cannot save ${f.path} (EIO); not rolled back (could not verify target); check the settings and ${f.marker}`,
    });
  });
  assert.deepEqual(readdirSync(f.agentDir).sort(), [NAME, `${NAME}.saving`]);
  assert.equal(readFileSync(f.path).length, 0);
  assert.equal(readFileSync(f.marker).length, 0);
});

test("backup verification preserves a failed read and a failed close after rollback failed", (t) => {
  const f = fixture(t);
  const marker = `${f.user}.saving`;
  writeFileSync(f.user, previous);
  let verifying = false;
  assertFailedSave(
    t,
    f,
    f.user,
    `Cannot save ${f.user} (ENOSPC); rollback failed (ENOSPC); could not verify ${marker} (EIO); close failed (EBADF)`,
    undefined,
    {
      readSync:
        (read) =>
        (fd, ...args) => {
          if (fdPath(fd) !== marker) return read(fd, ...args);
          verifying = true;
          throw ioError("EIO");
        },
      closeSync: (close) => (fd) => {
        const fail = verifying && fdPath(fd) === marker;
        close(fd);
        if (fail) throw ioError("EBADF");
      },
    },
  );
  assert.deepEqual(readFileSync(marker), Buffer.from(previous));
});

test("a failed rollback never recommends a replacement marker for recovery", (t) => {
  const f = fixture(t);
  const marker = `${f.user}.saving`;
  const other = join(f.base, "other");
  writeFileSync(f.user, "version: 1\n");
  writeFileSync(other, "other backup");
  let replaced = false;
  assertFailedSave(
    t,
    f,
    f.user,
    `Cannot save ${f.user} (ENOSPC); rollback failed (ENOSPC); could not verify ${marker}`,
    () => {
      if (!replaced) renameSync(other, marker);
      replaced = true;
    },
  );
  assert.equal(readFileSync(marker, "utf8"), "other backup");
});

for (const method of ["lstatSync", "unlinkSync"]) {
  test(`a partial backup and failed ${method} report both errors without losing either file`, (t) => {
    const f = fixture(t);
    const marker = `${f.user}.saving`;
    const original = "version: 1\n";
    writeFileSync(f.user, original);
    const before = statSync(f.user);
    const verify = method === "lstatSync";
    const advice = verify
      ? ""
      : ". After checking the settings and that no save is active, you can remove this marker.";
    let partial = false;
    assertFailedSave(
      t,
      f,
      marker,
      `Cannot save ${f.user} (ENOSPC); target unchanged, but could not ${verify ? "verify" : "remove"} ${marker} (EACCES); the backup may be incomplete${advice}`,
      () => {
        partial = true;
      },
      {
        [method]:
          (original) =>
          (path, ...args) => {
            if (partial && path.endsWith(".saving")) throw ioError("EACCES");
            return original(path, ...args);
          },
      },
    );
    assert.equal(statSync(f.user).ino, before.ino);
    assert.equal(readFileSync(f.user, "utf8"), original);
    assert.equal(readFileSync(marker, "utf8"), original[0]);
    assert.deepEqual(readdirSync(f.agentDir), [NAME, `${NAME}.saving`]);
  });
}

for (const stage of ["saved", "restored", "removed"]) {
  test(`failed marker removal reports the ${stage} target and still syncs its directory`, (t) => {
    const f = fixture(t);
    const original = "version: 1\n# original\n";
    const marker = `${f.workspace}.saving`;
    writeFileSync(f.user, "version: 1\n");
    const dir = join(f.cwd, ".pi");
    mkdirSync(dir);
    if (stage !== "removed") writeFileSync(f.workspace, original);
    let failWrite = stage !== "saved";
    let cleanup = false;
    let synced = false;
    const outcome =
      stage === "saved"
        ? `Saved ${f.workspace}`
        : `Cannot save ${f.workspace} (ENOSPC); ${stage === "removed" ? "new file removed" : "previous text restored"}`;
    const overrides = {
      fsyncSync: (sync) => (fd) => {
        if (failWrite && fdPath(fd) === f.workspace) {
          failWrite = false;
          throw ioError("ENOSPC");
        }
        if (cleanup && fdPath(fd) === dir) synced = true;
        sync(fd);
      },
      unlinkSync: (unlink) => (path) => {
        if (!path.endsWith(".saving")) return unlink(path);
        cleanup = true;
        throw ioError("EBUSY");
      },
    };
    withFs(t, overrides, () => {
      const save = () => writeSettingsFile(f.location(), "workspace", () => "changed");
      const message = `${outcome}, but could not remove ${marker} (EBUSY). After checking the settings and that no save is active, you can remove this marker.`;
      if (stage === "saved") {
        assert.deepEqual(save(), {
          path: f.workspace,
          target: f.workspace,
          cleanupWarning: message,
        });
      } else assert.throws(save, { message });
    });
    assert(synced);
    assert.deepEqual(readdirSync(f.agentDir), [NAME]);
    assert.deepEqual(
      readdirSync(dir),
      stage === "removed" ? [`${NAME}.saving`] : [NAME, `${NAME}.saving`],
    );
    assert.equal(readFileSync(marker, "utf8"), stage === "removed" ? "" : original);
    const expected = { saved: "changed", restored: original, removed: undefined }[stage];
    if (expected) assert.equal(readFileSync(f.workspace, "utf8"), expected);
    rmSync(marker);
    assert.equal(readSettingsFiles(f.location()).workspace, expected);
  });
}

test("a failed rollback of a newly created file does not suggest restoring the empty backup", (t) => {
  const f = fixture(t);
  assertFailedSave(
    t,
    f,
    f.user,
    `Cannot save ${f.user} (ENOSPC); rollback failed (EIO); the file did not exist before; check the partial file and empty marker ${f.user}.saving`,
    undefined,
    {
      unlinkSync: (unlink) => (path) => {
        if (path.endsWith(`/${NAME}`)) throw ioError("EIO");
        return unlink(path);
      },
    },
  );
  assert.equal(readFileSync(f.user, "utf8"), "c");
  assert.equal(readFileSync(`${f.user}.saving`, "utf8"), "");
  assert.deepEqual(readdirSync(f.agentDir), [NAME, `${NAME}.saving`]);
});

for (const stage of ["backup", "new file", "existing file"]) {
  test(`${stage} close failure preserves ENOSPC and releases locks`, (t) => {
    const f = fixture(t);
    const original = stage === "new file" ? undefined : "version: 1\n";
    if (original) writeFileSync(f.user, original);
    const path = stage === "backup" ? `${f.user}.saving` : f.user;
    const outcome = {
      backup: "close failed (EIO); target unchanged",
      "new file": "close failed (EIO); new file removed",
      "existing file": `rollback failed (ENOSPC); its previous text is in ${f.user}.saving; close failed (EIO)`,
    }[stage];
    let partial = false;
    assertFailedSave(
      t,
      f,
      path,
      `Cannot save ${f.user} (ENOSPC); ${outcome}`,
      () => {
        partial = true;
      },
      {
        closeSync: (close) => (fd) => {
          const fail = partial && fdPath(fd) === path;
          close(fd);
          if (fail) throw ioError("EIO");
        },
      },
    );
    if (stage === "existing file") {
      assert.equal(readFileSync(`${f.user}.saving`, "utf8"), original);
      rmSync(`${f.user}.saving`);
    }
    assert.deepEqual(readdirSync(f.agentDir), original ? [NAME] : []);
    assert.equal(readSettingsFiles(f.location()).user, original);
  });
}

test("a new target close failure rolls back instead of returning a save receipt", (t) => {
  const f = fixture(t);
  withFs(t, failOnce("closeSync", `/${NAME}`), () => {
    assert.throws(() => writeSettingsFile(f.location(), "user", () => "changed"), {
      message: `Cannot save ${f.user}: close failed (EIO); new file removed`,
    });
  });
  assert.deepEqual(readdirSync(f.agentDir), []);
});

test("an existing target close failure after saving does not undo the save or leak a lock", (t) => {
  const f = fixture(t);
  writeFileSync(f.user, "version: 1\n");
  withFs(t, failOnce("closeSync", `/${NAME}`), () => {
    const saved = writeSettingsFile(f.location(), "user", () => "changed");
    assert.equal(saved.cleanupWarning, `Saved ${f.user}, but close failed (EIO)`);
  });
  assert.deepEqual(readdirSync(f.agentDir), [NAME]);
  assert.equal(readSettingsFiles(f.location()).user, "changed");
});

test("a committed save reports both close and marker verification issues", (t) => {
  const f = fixture(t);
  const marker = `${f.user}.saving`;
  const other = join(f.base, "other");
  writeFileSync(f.user, "version: 1\n");
  writeFileSync(other, "other backup");
  let replaced = false;
  const overrides = {
    fsyncSync: (sync) => (fd) => {
      sync(fd);
      if (fdPath(fd) === f.user) {
        renameSync(other, marker);
        replaced = true;
      }
    },
    closeSync: (close) => (fd) => {
      const fail = replaced && fdPath(fd) === f.user;
      close(fd);
      if (fail) throw ioError("EIO");
    },
  };
  withFs(t, overrides, () => {
    const saved = writeSettingsFile(f.location(), "user", () => "changed");
    assert.equal(
      saved.cleanupWarning,
      `Saved ${f.user}, but close failed (EIO); could not verify ${marker}`,
    );
  });
  assert.equal(readFileSync(f.user, "utf8"), "changed");
  assert.equal(readFileSync(marker, "utf8"), "other backup");
});

test("a save that stopped part way blocks the next save until it is resolved", (t) => {
  const f = fixture(t);
  writeFileSync(f.user, "version: 1\n");
  writeFileSync(join(f.agentDir, `${NAME}.saving`), "version: 1\n");
  assert.throws(() => writeSettingsFile(f.location(), "user", () => "version: 1\n# saved\n"), {
    message: /^Cannot read settings: could not obtain a stable snapshot/,
  });
  assert.equal(readFileSync(f.user, "utf8"), "version: 1\n");
});
