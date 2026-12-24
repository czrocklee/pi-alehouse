import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readLanternSettings } from "../../../packages/lantern/settings.ts";
import { DEFAULT_USAGE_THRESHOLDS } from "../../../src/settings/ui.ts";
import { TEST_FOOTER } from "../../support/footer-recipe.mjs";
import { parseFooterSetting } from "../../../packages/lantern/settings/footer-recipe.ts";

const FILE_NAME = "alehouse.yaml";
const PRIVATE = "private-fixture-do-not-echo";
const READ_HINT = /Cannot read alehouse\.yaml/;
const STATUS_HINT = /status:<key> with a non-reserved key of 1-128 UTF-16 code units/;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), `alehouse-footer-${PRIVATE}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  mkdirSync(agentDir);
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  const path = join(agentDir, FILE_NAME);
  const workspace = join(cwd, ".pi", FILE_NAME);
  const location = { agentDir, cwd, projectTrusted: false };
  return {
    root,
    path,
    workspace,
    location,
    read: (projectTrusted = false) => readLanternSettings({ ...location, projectTrusted }),
    write: (data) => writeFileSync(path, data),
  };
}

function assertDiagnostic(message, hint) {
  assert.match(message, hint);
  assert.ok(!message.includes(PRIVATE), "diagnostic must not expose private input or paths");
}

function assertInvalid(read, hint, label) {
  assert.throws(
    read,
    (error) => {
      assert.ok(error instanceof Error);
      assertDiagnostic(error.message, hint);
      assert.equal(error.cause, undefined);
      return true;
    },
    label,
  );
}

const footerYaml = (footer) => `version: 1\nui:\n  footer: ${JSON.stringify(footer)}\n`;

function inspectInChild(location) {
  const module = new URL("../../../packages/lantern/settings.ts", import.meta.url);
  const output = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
      import { readLanternSettings } from ${JSON.stringify(module.href)};
      try {
        console.log(JSON.stringify({ settings: readLanternSettings(JSON.parse(process.argv[1])) }));
      } catch (error) {
        console.log(JSON.stringify({ error: error.message }));
      }
      `,
      "--",
      JSON.stringify(location),
    ],
    { cwd: location.cwd, env: {}, encoding: "utf8", timeout: 5_000, killSignal: "SIGKILL" },
  );
  return JSON.parse(output);
}

test("the example YAML mounts every built-in part without warnings", (t) => {
  const f = fixture(t);
  f.write(readFileSync(new URL("../../../examples/alehouse.yaml", import.meta.url)));
  const { footer, footerWarning, appearanceWarning } = f.read();
  assert.deepEqual(footer, TEST_FOOTER);
  assert.equal(footerWarning, undefined);
  assert.equal(appearanceWarning, undefined);
});

test("absence and explicit false are distinct", (t) => {
  const f = fixture(t);
  // A working directory and its parent may also contain decoys, not settings sources.
  writeFileSync(join(f.root, FILE_NAME), footerYaml(false));
  writeFileSync(join(f.location.cwd, FILE_NAME), footerYaml(false));
  assert.equal(f.read(true).footer, undefined);
  assert.deepEqual(f.read().appearance, { borderLabels: true });
  assert.deepEqual(readdirSync(f.location.agentDir), []);
  f.write("version: 1\nui: { borderLabels: false }\n");
  assert.equal(f.read().footer, undefined);
  assert.deepEqual(f.read().appearance, { borderLabels: false });
  const disabled = footerYaml(false);
  f.write(disabled);
  const result = f.read();
  assert.equal(result.footer, false);
  assert.equal(result.footerWarning, undefined);
  assert.equal(readFileSync(f.path, "utf8"), disabled);
});

test("only trusted workspace YAML can affect appearance, and its footer is illegal", (t) => {
  const f = fixture(t);
  const recipe = { left: ["model", "status:vendor:Build"], right: ["health"] };
  f.write(footerYaml(recipe));
  writeFileSync(f.workspace, "version: 1\nui: { borderLabels: false }\n");
  assert.deepEqual(f.read().footer, recipe);
  assert.equal(f.read().appearance.borderLabels, true);
  assert.deepEqual(f.read(true).footer, recipe);
  assert.equal(f.read(true).appearance.borderLabels, false);
  assert.equal(f.read(true).footerWarning, undefined);

  writeFileSync(f.workspace, "version: 1\nui: { footer: false, borderLabels: false }\n");
  assert.deepEqual(f.read().footer, recipe);
  assert.equal(f.read().footerWarning, undefined);
  assert.equal(f.read().appearance.borderLabels, true);
  const trusted = f.read(true);
  assert.equal(trusted.footer, undefined);
  assertDiagnostic(trusted.footerWarning, /workspace settings: ui\.footer:.*user-only/);
  assert.equal(
    trusted.appearance.borderLabels,
    false,
    "illegal footer does not discard workspace appearance",
  );
  assert.equal(trusted.appearanceWarning, undefined);
});

test("Lantern validates labels in both layers, but never Steward's beer mugs field", (t) => {
  const f = fixture(t);
  const recipe = { left: ["health"], right: [] };
  f.write(
    `version: 1\nui: { footer: ${JSON.stringify(recipe)}, borderLabels: false, beerMugs: invalid }\n`,
  );
  const expected = { footer: recipe, thresholds: DEFAULT_USAGE_THRESHOLDS, warnings: [] };
  assert.deepEqual(f.read(), { ...expected, appearance: { borderLabels: false } });
  writeFileSync(f.workspace, "version: 1\nui: { beerMugs: null, borderLabels: true }\n");
  assert.deepEqual(f.read(true), { ...expected, appearance: { borderLabels: true } });
  f.write("version: 1\nui: { borderLabels: null }\n");
  assertDiagnostic(f.read(true).appearanceWarning, /user settings: ui\.borderLabels/);
});

test("consumer warnings are independent and never quote values or unknown field names", (t) => {
  const f = fixture(t);
  for (const footer of [
    true,
    null,
    { left: ["model"] },
    { left: [], right: [] },
    { left: ["model"], right: ["model"] },
    { left: [PRIVATE], right: [] },
    { left: [`status:\n${PRIVATE}`], right: [] },
  ]) {
    f.write(`version: 1\nui: { footer: ${JSON.stringify(footer)}, borderLabels: false }\n`);
    const settings = f.read();
    assert.equal(settings.footer, undefined);
    assertDiagnostic(settings.footerWarning, /user settings: ui\.footer/);
    assertDiagnostic(
      settings.footerWarning,
      String(footer?.left?.[0]).startsWith("status:")
        ? /a status part needs a non-reserved key of 1-128 UTF-16 code units/
        : /expected false or a nonempty recipe/,
    );
    assert.deepEqual(settings.appearance, { borderLabels: false });
    assert.equal(settings.appearanceWarning, undefined);
  }

  f.write(`version: 1\nui: { footer: false, borderLabels: "${PRIVATE}" }\n`);
  const settings = f.read();
  assert.equal(settings.footer, false);
  assert.equal(settings.footerWarning, undefined);
  assert.equal(settings.appearance, undefined, "an invalid appearance is not applied");
  assertDiagnostic(settings.appearanceWarning, /user settings: ui\.borderLabels/);

  f.write(`version: 1\nui: { "${PRIVATE}": false }\n`);
  const invalid = f.read();
  assertDiagnostic(invalid.appearanceWarning, /user settings: ui: unknown field/);
  assertDiagnostic(invalid.footerWarning, /user settings: ui: unknown field/);
});

test("malformed YAML and invalid envelopes fail with sanitized source locations", (t) => {
  const f = fixture(t);
  for (const source of [
    "",
    `version: 1\nui: { footer: [${PRIVATE}\n`,
    `version: ${PRIVATE}\n`,
    `version: 1\n${PRIVATE}: true\n`,
    "ui: { footer: false }\n",
  ]) {
    f.write(source);
    assertInvalid(f.read, /user settings at line \d+, column \d+/);
  }
  f.write(footerYaml(false));
  writeFileSync(f.workspace, `version: 1\nui: { footer: [${PRIVATE}\n`);
  assert.equal(f.read().footer, false);
  assertInvalid(() => f.read(true), /workspace settings at line \d+, column \d+/);
});

test("read boundaries require absolute directories and an explicit trust decision", (t) => {
  const f = fixture(t);
  for (const location of [
    { ...f.location, agentDir: "." },
    { ...f.location, cwd: "." },
    { ...f.location, projectTrusted: undefined },
  ]) {
    assertInvalid(() => readLanternSettings(location), READ_HINT);
  }
});

test("a declarative user symlink is allowed but read errors never look like absence", (t) => {
  const f = fixture(t);
  const target = join(f.root, `${PRIVATE}.yaml`);
  symlinkSync(target, f.path);
  assertInvalid(f.read, READ_HINT);
  writeFileSync(target, footerYaml(false));
  assert.equal(f.read().footer, false);
  writeFileSync(target, Buffer.from([0xff]));
  assertInvalid(f.read, READ_HINT);
  rmSync(target);
  mkdirSync(target);
  assertInvalid(f.read, READ_HINT);
});

test("direct and symlinked FIFOs fail without blocking", (t) => {
  const f = fixture(t);
  execFileSync("mkfifo", [f.path], { timeout: 5_000 });
  assertDiagnostic(inspectInChild(f.location).error, READ_HINT);
  rmSync(f.path);
  const fifo = join(f.root, "fifo");
  execFileSync("mkfifo", [fifo], { timeout: 5_000 });
  symlinkSync(fifo, f.path);
  assertDiagnostic(inspectInChild(f.location).error, READ_HINT);
});

test("footer codec retains false and returns an ordered copy without merging defaults", (t) => {
  assert.equal(parseFooterSetting(false), false);
  const recipe = Object.freeze({
    left: Object.freeze(["health", "status:vendor:Build", "context"]),
    right: Object.freeze(["otherStatuses", "status:vendor:build", `status:${"🛠".repeat(64)}`]),
  });
  const result = parseFooterSetting(recipe);
  assert.deepEqual(result, recipe);
  assert.notEqual(result.left, recipe.left);
  assert.notEqual(result.right, recipe.right);
  const f = fixture(t);
  f.write(footerYaml(recipe));
  assert.deepEqual(f.read().footer, recipe);
});

test("footer codec rejects malformed input without evaluating getters or proxies", () => {
  let inspected = false;
  function failOnRead() {
    inspected = true;
    throw new Error(PRIVATE);
  }
  const sparse = ["model"];
  sparse.length = 2;
  for (const [value, hint] of [
    [undefined, /Use false or an object with "left" and "right" arrays/],
    [{ footer: false }, /Use false or an object/],
    [{ left: [], right: [] }, /at least one nonempty side/],
    [{ left: [PRIVATE], right: [] }, /no unknown or repeated parts/],
    [{ left: ["model"], right: ["model"] }, /no unknown or repeated parts/],
    [{ left: sparse, right: [] }, /no unknown or repeated parts/],
    [
      {
        get left() {
          return failOnRead();
        },
        right: [],
      },
      /Use false or an object/,
    ],
    [{ left: new Proxy([], { get: failOnRead }), right: [] }, /Use false or an object/],
    ...[
      "",
      "x".repeat(129),
      "🛠".repeat(64) + "x",
      "foo bar",
      "foo\tbar",
      "bar\u0085foo",
      "bar\u200dfoo",
      "\u0000build",
      "build\u001b",
      "\u007fbuild",
      "\u00a0build",
      "session-health",
      "approval",
      `\n${PRIVATE}`,
    ].map((key) => [{ left: [`status:${key}`], right: [] }, STATUS_HINT]),
  ]) {
    assertInvalid(() => parseFooterSetting(value), hint);
  }
  assert.equal(inspected, false);
});
