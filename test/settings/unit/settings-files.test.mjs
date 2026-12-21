import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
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
  write(join(f.agentDir, `${fileName}.saving`), "version: 1\n");
  // Another process finishes the save while this one waits.
  const finish = `
    const { unlinkSync, writeFileSync } = require("node:fs");
    setTimeout(() => {
      writeFileSync(${JSON.stringify(f.userPath)}, "version: 1\\ndelegation:\\n  mode: manual\\n");
      unlinkSync(${JSON.stringify(join(f.agentDir, `${fileName}.saving`))});
    }, 150);`;
  const child = spawn(process.execPath, ["-e", finish], { stdio: "ignore" });
  t.after(() => child.kill());
  const started = Date.now();
  assert.deepEqual(readSettingsFiles({ agentDir: f.agentDir, cwd: f.cwd, projectTrusted: true }), {
    user: "version: 1\ndelegation:\n  mode: manual\n",
    workspace: undefined,
  });
  assert(Date.now() - started >= 100, "it waited for the save");
});

test("a save that stopped part way leaves its marker, and reading refuses until it is resolved", (t) => {
  const f = fixture(t);
  write(f.workspacePath, "version: 1\n");
  write(join(f.piDir, `${fileName}.saving`), "version: 1\n");
  assert.throws(
    () => readSettingsFiles({ agentDir: f.agentDir, cwd: f.cwd, projectTrusted: true }),
    {
      message:
        "Cannot read settings: a save is in progress or left a marker behind. Once no save is active, check the settings and alehouse.yaml.saving beside them before removing alehouse.yaml.saving; the backup may be incomplete.",
    },
  );
  // Untrusted, the workspace is not read, so its marker does not matter.
  assert.deepEqual(
    readSettingsFiles({ agentDir: f.agentDir, cwd: f.cwd, projectTrusted: false }),
    absent,
  );
});
