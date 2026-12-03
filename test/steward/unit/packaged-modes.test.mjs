import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { packagedModes } from "../../../dist/packages/steward/runtime/packaged-modes.js";
import {
  readPackagedModes,
  resolveDelegationBehavior,
  workGuideline,
} from "../../../dist/packages/steward/settings/delegation.js";
import { parseSettingsDocument } from "../../support/settings-design-document.mjs";

const source = new URL("../../../packages/steward/defaults.yaml", import.meta.url);

test("Steward ships three modes, least to most handed off, starting in lead", () => {
  const { mode, modes } = packagedModes();
  assert.equal(mode, "lead");
  assert.deepEqual(Object.keys(modes), ["manual", "lead", "supervisor"]);
  const expected = {
    manual: /only when the user asks/,
    lead: /^Lead the work:.*Hand off independent pieces/,
    supervisor: /^Supervise the work:/,
  };
  for (const [name, pattern] of Object.entries(expected)) {
    const line = workGuideline(modes, name);
    assert.match(line, pattern);
    assert.doesNotMatch(line, /\b(?:web|bash|scout)\b/i);
    assert.doesNotMatch(line, /\n|\s{2}/, "one folded paragraph");
  }
  assert.equal(new Set(Object.values(modes).map(({ guideline }) => guideline)).size, 3);
  assert.throws(() => workGuideline(modes, "toString"), /Unknown mode/);
  assert.equal(packagedModes(), packagedModes(), "read once");
});

test("the packaged defaults are a user document users can copy from", () => {
  const text = readFileSync(source, "utf8");
  const document = parseSettingsDocument(text, "user");
  assert.deepEqual(Object.keys(document.delegation), ["mode", "modes"]);
  assert.deepEqual(document.delegation.modes, packagedModes().modes);
  assert.equal(
    readFileSync(new URL("../../../dist/packages/steward/defaults.yaml", import.meta.url), "utf8"),
    text,
    "the build ships the source file as is",
  );
});

test("packaged modes are frozen, and each resolve returns its own copy", () => {
  const packaged = packagedModes();
  assert.ok(Object.isFrozen(packaged) && Object.isFrozen(packaged.modes));
  assert.ok(Object.isFrozen(packaged.modes.manual));
  const first = resolveDelegationBehavior({}, packaged);
  first.modes.manual.guideline = "changed";
  delete first.modes.lead;
  const second = resolveDelegationBehavior({}, packaged);
  assert.match(second.modes.manual.guideline, /only when the user asks/);
  assert.ok(Object.hasOwn(second.modes, "lead"));
});

test("packaged defaults hold only a valid mode and modes", () => {
  const read = (delegation) => readPackagedModes({ version: 1, delegation });
  const modes = { solo: { guideline: "Work alone." } };
  assert.deepEqual(read({ mode: "solo", modes }), { mode: "solo", modes });
  for (const [delegation, message] of [
    [undefined, "packaged settings: delegation: expected a mapping"],
    [{ modes }, "packaged settings: delegation: expected mode and modes"],
    [{ mode: "solo" }, "packaged settings: delegation: expected mode and modes"],
    [{ mode: "lead", modes }, "packaged settings: delegation.mode: not a packaged mode"],
    [{ mode: "solo", modes, enabled: true }, "packaged settings: delegation: unknown field"],
    [
      { mode: "solo", modes: { solo: { guideline: "a\nb" } } },
      "packaged settings: delegation.modes.*.guideline: expected one nonblank printable line of up to 1024 UTF-16 units",
    ],
  ])
    assert.throws(() => read(delegation), { message }, JSON.stringify(delegation));
});
