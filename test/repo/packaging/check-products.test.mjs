import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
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
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { onPiLine } from "../../support/pi-jsonl.mjs";
import { productCheckPlan, snapshotPreviews } from "../../../scripts/checks/check-products.mjs";
import {
  allowsStewardExternal,
  allowsStewardLocalEdge,
  assertStewardEntrypoints,
  assertStewardTarball,
  stewardFiles,
  stewardModules,
} from "../../../scripts/checks/steward-artifact.mjs";

const archives = ["hearth", "joinery", "lantern", "steward"].map(
  (name) => `pi-alehouse-${name}-0.1.0-preview.0.tgz`,
);

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "alehouse-products-inventory-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const input = join(root, "input");
  const snapshot = join(root, "snapshot");
  const checksums = join(input, "SHA256SUMS");
  mkdirSync(input);
  const rows = archives.map((name) => {
    writeFileSync(join(input, name), name);
    return `${createHash("sha256").update(name).digest("hex")}  ${name}`;
  });
  writeFileSync(checksums, rows.join("\n") + "\n");
  return { root, input, snapshot, checksums, rows };
}

test("Pi JSONL splits only on LF, even across chunks inside a Unicode separator", async () => {
  const first = { text: "a\u2028b\u2029c" };
  const second = { type: "agent_settled" };
  const bytes = Buffer.from(`${JSON.stringify(first)}\r\n${JSON.stringify(second)}\n`);
  const split = bytes.indexOf("\u2028") + 1;
  const stdout = Readable.from([bytes.subarray(0, split), bytes.subarray(split)], {
    objectMode: false,
  });
  const records = [];
  onPiLine(stdout, (line) => records.push(JSON.parse(line)));
  await once(stdout, "end");
  assert.deepEqual(records, [first, second]);
});

test("snapshots exactly the bytes verified by the current preview inventory", (t) => {
  const { input, snapshot, checksums, rows } = fixture(t);
  // The packer emits a fixed order; the reader accepts reordered complete inventories.
  writeFileSync(checksums, rows.toReversed().join("\n") + "\n");
  const observed = snapshotPreviews(input, snapshot);
  assert.deepEqual([...observed.keys()], archives);
  for (const [index, name] of archives.entries()) {
    // Replacing caller input after validation cannot affect the npm inputs.
    writeFileSync(join(input, name), "different input");
    assert.equal(readFileSync(join(snapshot, name), "utf8"), name);
    assert.equal(observed.get(name).sha256, rows[index].split(" ")[0]);
    assert.equal(
      observed.get(name).integrity,
      `sha512-${createHash("sha512").update(name).digest("base64")}`,
    );
  }
});

test("replacement installs the candidate, then an optional upgrade starts from the previous build", () => {
  for (const args of [[], ["new"]]) {
    assert.deepEqual(productCheckPlan(args), {
      previews: args[0],
      upgradeFrom: undefined,
      delegation: false,
      switchSources: ["candidate"],
    });
    assert.deepEqual(productCheckPlan(["--plugin-delegation", ...args]), {
      previews: args[0],
      upgradeFrom: undefined,
      delegation: true,
      switchSources: [],
    });
  }
  assert.deepEqual(productCheckPlan(["--upgrade-from", "old", "new"]), {
    previews: "new",
    upgradeFrom: "old",
    delegation: false,
    switchSources: ["candidate", "previous"],
  });
});

test("upgrade paths must unambiguously select two distinct verified builds", (t) => {
  const previous = fixture(t);
  const candidate = fixture(t);
  const reject = (from, to, reason) => {
    const result = spawnSync(
      process.execPath,
      [
        "--permission",
        "--allow-fs-read=*",
        `--allow-fs-write=${candidate.root}`,
        join(import.meta.dirname, "../../../scripts/checks/check-products.mjs"),
        "--upgrade-from",
        from,
        to,
      ],
      { encoding: "utf8", env: { TMPDIR: candidate.root }, timeout: 10_000 },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, reason);
    assert.deepEqual(readdirSync(candidate.root), ["input"]);
  };
  writeFileSync(previous.checksums, previous.rows.toReversed().join("\n") + "\n");
  reject(previous.input, candidate.input, /identical preview archives/);

  const link = join(previous.root, "current");
  symlinkSync(candidate.input, link);
  // The filesystem selects candidate.input; lexical normalization selects previous.input.
  const ambiguous = `${link}/../input`;
  reject(ambiguous, candidate.input, /real, canonical preview directory/);
  reject(previous.input, ambiguous, /real, canonical preview directory/);

  for (const { input } of [previous, candidate]) {
    const path = join(input, archives[0]);
    writeFileSync(path, "changed");
    reject(previous.input, candidate.input, /Checksum mismatch/);
    writeFileSync(path, archives[0]);
  }
});

test("rejects extra inventory members before creating a snapshot", (t) => {
  const { input, snapshot } = fixture(t);
  writeFileSync(join(input, "extra.tgz"), "unexpected input");
  assert.throws(() => snapshotPreviews(input, snapshot), /inventory/);
  assert(!existsSync(snapshot));
});

test("rejects duplicate, missing and noncanonical checksum paths", (t) => {
  const { input, checksums, rows, snapshot } = fixture(t);
  for (const badRows of [
    [...rows, rows[0]],
    rows.slice(1),
    [rows[0].replace("  ", "  ../"), ...rows.slice(1)],
    [rows[0].replace("  ", " *"), ...rows.slice(1)],
  ]) {
    writeFileSync(checksums, badRows.join("\n") + "\n");
    assert.throws(() => snapshotPreviews(input, snapshot), /SHA256SUMS|Missing tarball checksum/);
    assert(!existsSync(snapshot));
  }
});

for (const name of archives)
  test(`a checksum mismatch in ${name} leaves no partial snapshot`, (t) => {
    const { input, snapshot } = fixture(t);
    writeFileSync(join(input, name), "modified archive");
    assert.throws(() => snapshotPreviews(input, snapshot), /Checksum mismatch/);
    assert(!existsSync(snapshot));
  });

for (const name of ["SHA256SUMS", archives[0]])
  test(`a hard link to ${name} is refused even when all bytes match`, (t) => {
    const { root, input, snapshot } = fixture(t);
    linkSync(join(input, name), join(root, "other"));
    assert.throws(() => snapshotPreviews(input, snapshot), /regular file/);
    assert(!existsSync(snapshot));
  });

test("rejects symlink aliases for both the directory and a tarball", (t) => {
  const { root, input, snapshot } = fixture(t);
  const alias = join(root, "alias");
  symlinkSync(input, alias);
  assert.throws(() => snapshotPreviews(alias, snapshot), /real, canonical preview directory/);
  const archive = join(input, archives[0]);
  const target = join(root, "other");
  writeFileSync(target, archives[0]);
  rmSync(archive);
  symlinkSync(target, archive);
  assert.throws(() => snapshotPreviews(input, snapshot), { code: "ELOOP" });
  assert(!existsSync(snapshot));
});

test("Steward inventory requires both entries and their exact closures", () => {
  // The entries are siblings that share the router and settings readers.
  // Only the plugin carries supervision, this session's routing choices and
  // their handoff to a new session, and the Delegation panel's reviewed saves.
  const host = new Set(stewardModules["./host"]);
  const plugin = new Set(stewardModules["."]);
  const members = (stems) => stems.flatMap((stem) => [`lib/${stem}.d.ts`, `lib/${stem}.js`]).sort();
  const writer = [
    ...members([
      "packages/steward/runtime/delegation-save",
      "src/settings/save",
      "src/settings/source-edit",
    ]),
    "lib/src/shared/settings-write.d.mts",
    "lib/src/shared/settings-write.mjs",
  ];
  const review = members(["packages/steward/ui/delegation-save-review"]);
  const supervision = (member) =>
    /^lib\/packages\/steward\/(supervision\.|ui\/|presentation\/|runtime\/(activity-observer|activity-types|line-preview|run-badges|source-stats|user-stop)\.)/.test(
      member,
    ) ||
    /^lib\/src\/shared\/(overlay-protocol|stats-protocol|ui-prompt-observer|usage-figures)\./.test(
      member,
    );
  const pluginOnly = [...plugin.difference(host)];
  assert.deepEqual(
    pluginOnly.filter((member) => !supervision(member)).sort(),
    [
      ...members([
        "packages/steward/index",
        "packages/steward/runtime/session-handoff",
        "packages/steward/runtime/session-preset",
        "packages/steward/runtime/session-report",
        "packages/steward/runtime/session-routing",
        "packages/steward/runtime/settings-report",
        "src/commands/entry",
        "src/settings/report",
      ]),
      ...writer,
    ].sort(),
  );
  for (const member of [
    ...members([
      "packages/steward/supervision",
      "packages/steward/presentation/observe-display",
      "packages/steward/ui/subagents-widget",
      "packages/steward/ui/agents-panel",
      "packages/steward/ui/agents-panel-layout",
      "packages/steward/ui/agent-detail",
      "packages/steward/ui/agent-detail-actions-menu",
      "packages/steward/ui/agent-detail-transcript-cache",
      "packages/steward/ui/run-fields",
      "packages/steward/ui/runs",
      "packages/steward/ui/runs-layout",
      "packages/steward/ui/run-result",
    ]),
    "lib/src/shared/usage-figures.d.mts",
    "lib/src/shared/usage-figures.mjs",
    ...review,
  ])
    assert(pluginOnly.includes(member), member);
  assert.equal([...host].some(supervision), false, "the host entry has no supervision view");
  assert.deepEqual([...host.difference(plugin)].sort(), members(["packages/steward/host"]));

  const listing =
    stewardFiles
      .toReversed()
      .map((path) => `package/${path}`)
      .join("\n") + "\n";
  assertStewardTarball(listing);
  for (const extra of [
    "package/lib/packages/steward/routing.js",
    "package/lib/packages/hearth/runtime/session.js",
    "package/lib/packages/steward/tools/parent-tools.js",
    "package/lib/packages/joinery/controls.js",
    "package/lib/src/shared/settings-write.mjs", // Even a duplicate approved member fails.
    "package/package.json",
  ])
    assert.throws(() => assertStewardTarball(listing + extra + "\n"), /plugin and host closures/);
  const entries = members(
    ["index", "host", "router", "runtime/resolve-route"].map((name) => `packages/steward/${name}`),
  );
  for (const member of [...entries, ...writer, ...review]) {
    const row = `package/${member}\n`;
    assert(listing.includes(row), member);
    assert.throws(() => assertStewardTarball(listing.replace(row, "")), /plugin and host closures/);
  }
});

test("Steward's Agents panel owns both views; shared Run facts depend on neither", () => {
  const ui = (name) => `lib/packages/steward/ui/${name}.js`;
  const edge = (from, to, typeOnly = false) =>
    allowsStewardLocalEdge(ui(from), ui(to), { typeOnly });
  for (const view of ["agent-detail", "runs"]) {
    assert(edge("agents-panel", view));
    assert(edge("panel-coordinator", view, true));
    assert(!edge("panel-coordinator", view));
  }
  assert(edge("agent-detail-fields", "run-fields"));
  assert(edge("runs", "run-fields"));
  const detail = [
    "agent-detail",
    "agent-detail-actions-menu",
    "agent-detail-layout",
    "agent-detail-fields",
    "agent-detail-controls",
    "agent-detail-transcript-cache",
  ];
  const runs = ["runs", "runs-layout", "run-result"];
  for (const [views, other] of [
    [detail, runs],
    [runs, detail],
  ]) {
    for (const from of [...views, "run-fields", "run-presentation"])
      for (const to of ["agents-panel", ...other])
        assert(!edge(from, to, true), `${from} -> ${to}`);
  }
});

test("Steward confines writer calls to supervision and keeps readers read-only", () => {
  const steward = "lib/packages/steward";
  const save = `${steward}/runtime/delegation-save.js`;
  const review = `${steward}/ui/delegation-save-review.js`;
  const coordinator = `${steward}/ui/panel-coordinator.js`;
  const edit = "lib/src/settings/save.js";
  const sourceEdit = "lib/src/settings/source-edit.js";
  const write = "lib/src/shared/settings-write.mjs";
  const files = "lib/src/shared/settings-files.mjs";
  const edge = (from, to, typeOnly = false) => allowsStewardLocalEdge(from, to, { typeOnly });

  for (const [from, to] of [
    [`${steward}/supervision.js`, save],
    [coordinator, review],
    [save, edit],
    [save, write],
    [edit, sourceEdit],
    [write, files],
  ])
    assert(edge(from, to), `${from} -> ${to}`);
  for (const ui of [coordinator, review]) {
    assert(edge(ui, save, true), `${ui}: writer types are allowed`);
    assert(!edge(ui, save), `${ui}: writer values must be injected`);
    assert(!edge(ui, write), `${ui}: cannot access the filesystem writer directly`);
  }
  const layout = `${steward}/ui/delegation-layout.js`;
  const routing = `${steward}/runtime/session-routing.js`;
  assert(edge(layout, routing, true), "Delegation layout can describe the session choices");
  assert(!edge(layout, routing), "Delegation layout cannot load the session router");
  for (const reader of [
    layout,
    `${steward}/ui/agent-detail-layout.js`,
    `${steward}/ui/agent-detail-controls.js`,
    `${steward}/host.js`,
    `${steward}/runtime/delegation-settings.js`,
    `${steward}/runtime/settings-report.js`,
    `${steward}/runtime/session-report.js`,
    "lib/src/settings/document.js",
    "lib/src/settings/layers.js",
    "lib/src/settings/report.js",
    files,
  ])
    for (const writer of [save, edit, sourceEdit, write]) {
      assert(!edge(reader, writer), `${reader} -> ${writer}`);
      assert(!edge(reader, writer, true), `${reader} -> type ${writer}`);
    }
  assert(allowsStewardExternal(sourceEdit, "yaml"));
  assert(!allowsStewardExternal(sourceEdit, "node:fs"));
  assert(allowsStewardExternal(write, "node:fs"));
  assert(!allowsStewardExternal(write, "yaml"));
});

test("Steward exports the plugin and explicit host but Pi discovers only the plugin and no bin", () => {
  const index = "./lib/packages/steward/index";
  const host = "./lib/packages/steward/host";
  const parent = "./lib/packages/steward/runtime/tool-binding";
  const manifest = {
    type: "module",
    exports: {
      ".": { types: `${index}.d.ts`, import: `${index}.js` },
      "./host": { types: `${host}.d.ts`, import: `${host}.js` },
    },
    pi: { extensions: [`${index}.js`] },
  };
  assertStewardEntrypoints(manifest);
  for (const change of [
    { exports: { ".": manifest.exports["."] } },
    {
      exports: {
        ...manifest.exports,
        "./host": { ...manifest.exports["./host"], types: `${index}.d.ts` },
      },
    },
    { exports: { ...manifest.exports, "./parent": `${parent}.js` } },
    { pi: { extensions: [...manifest.pi.extensions, `${host}.js`] } },
    { pi: { extensions: [...manifest.pi.extensions, `${parent}.js`] } },
    { bin: {} },
    { directories: { bin: "lib" } },
  ])
    assert.throws(() => assertStewardEntrypoints({ ...manifest, ...change }));
});
