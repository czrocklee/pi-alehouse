import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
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
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readSettingsFiles } from "../../../src/shared/settings-files.mjs";
import { settingsTarget, writeSettingsFile } from "../../../src/shared/settings-write.mjs";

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

test("a save that stopped part way blocks the next save until it is resolved", (t) => {
  const f = fixture(t);
  writeFileSync(f.user, "version: 1\n");
  writeFileSync(join(f.agentDir, `${NAME}.saving`), "version: 1\n");
  assert.throws(() => writeSettingsFile(f.location(), "user", () => "version: 1\n# saved\n"), {
    message: /^Cannot read settings: a save is writing them, or one stopped part way/,
  });
  assert.equal(readFileSync(f.user, "utf8"), "version: 1\n");
});
