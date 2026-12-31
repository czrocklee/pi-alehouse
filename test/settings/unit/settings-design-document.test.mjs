import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseSettingsDocument } from "../../support/settings-design-document.mjs";

function rejects(text, scope, reason) {
  assert.throws(
    () => parseSettingsDocument(text, scope),
    (error) => {
      assert.match(
        error.message,
        new RegExp(`^${scope} settings at line [1-9]\\d*, column [1-9]\\d*:`),
      );
      assert.match(error.message, reason);
      assert(error.message.length <= 256);
      assert.doesNotMatch(error.message, /[\r\n]|SECRET_VALUE/);
      return true;
    },
  );
}

test("minimal documents return only authored fields; scope is explicit and closed", () => {
  for (const scope of ["user", "workspace"]) {
    assert.deepEqual(parseSettingsDocument("version: 1\n", scope), { version: 1 });
    rejects("# no document", scope, /document/);
  }
  for (const scope of [undefined, "global", "session", "packaged", "constructor", {}, null]) {
    assert.throws(() => parseSettingsDocument("version: 1", scope), /scope.*user.*workspace/);
  }
  rejects(Buffer.from("version: 1"), "user", /expected UTF-8 YAML text/);
});

test("both published user examples pass the offline editor schema", () => {
  for (const path of ["docs/reference/settings/alehouse.example.yaml", "examples/alehouse.yaml"]) {
    const text = readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
    parseSettingsDocument(text, "user");
  }
});

test("YAML 1.2 allows 中文注释, block and flow styles, and quoted numeric keys", () => {
  const result = parseSettingsDocument(
    `%YAML 1.2 # 中文注释
---
version: 1
# 定义但不启用
delegation:
  enabled: false
  childSkills: false
  models:
    defaultPreset: team
  capacity: { byProvider: { "10": 2, "false": 3, "null": 4 } }
ui: { footer: { left: [model, context], right: [cost, approval] } }
...`,
    "user",
  );
  assert.deepEqual(result, {
    version: 1,
    delegation: {
      enabled: false,
      childSkills: false,
      models: { defaultPreset: "team" },
      capacity: { byProvider: { 10: 2, false: 3, null: 4 } },
    },
    ui: { footer: { left: ["model", "context"], right: ["cost", "approval"] } },
  });
});

test("workspace allows only its fields, regardless of the value of a user-only field", () => {
  const shared = "version: 1\ndelegation: {mode: lead, childSkills: false}\nui: {beerMugs: true}";
  assert.deepEqual(parseSettingsDocument(shared, "workspace"), {
    version: 1,
    delegation: { mode: "lead", childSkills: false },
    ui: { beerMugs: true },
  });
  for (const [section, reason] of [
    ["delegation: {capacity: {}}", /delegation\.capacity:.*user-only/],
    ["delegation: {modes: {solo: {guideline: x}}}", /delegation\.modes:.*user-only/],
    ["ui: {footer: false}", /ui\.footer:.*user-only/],
    ["ui: {contextUsage: {}}", /ui\.contextUsage:.*user-only/],
    ["ui: {cacheHitRate: {colors: {critical: muted}}}", /ui\.cacheHitRate:.*user-only/],
    [
      "delegation:\n  capacity:\n    maxQueuedRuns: 2",
      /line 3, column 3: delegation\.capacity:.*user-only/,
    ],
  ]) {
    const text = `version: 1\n${section}`;
    parseSettingsDocument(text, "user");
    rejects(text, "workspace", reason);
  }
});

test("editor checks usage fields without inserting defaults or comparing siblings", () => {
  const ui = {
    contextUsage: { warningAt: 100, colors: {} },
    cacheHitRate: { criticalBelow: 0, colors: { warning: "text" } },
  };
  assert.deepEqual(parseSettingsDocument(`version: 1\nui: ${JSON.stringify(ui)}`, "user").ui, ui);
  for (const [section, reason] of [
    ["contextUsage: {warningAt: '70'}", /warningAt.*integer/],
    ["contextUsage: {criticalAt: 101}", /criticalAt.*100/],
    ["cacheHitRate: {warningBelow: -1}", /warningBelow.*0/],
    ["cacheHitRate: {criticalBelow: 89.5}", /criticalBelow.*integer/],
    ["contextUsage: {colors: {normal: SECRET_VALUE}}", /colors\.normal/],
    ["contextUsage: {colors: null}", /colors.*object/],
    ["cacheHitRate: {colors: {warning: null}}", /colors\.warning.*string/],
    ["cacheHitRate: {colors: {error: text}}", /colors.*unknown field/],
    ["cacheHitRate: {warningAt: 70}", /unknown field/],
  ])
    rejects(`version: 1\nui: {${section}}`, "user", reason);
});

test("validation is schema-only, not a model catalogue or footer consumer", () => {
  const result = parseSettingsDocument(
    `version: 1
delegation:
  models:
    defaultPreset: not-defined-here
    presets:
      fixture:
        version: "2"
        slots:
          d1: {model: not-registered/small}
          d2: {model: not-registered/small}
          d3: {model: not-registered/medium}
          d4: {model: not-registered/large, effort: max}
          d5: {model: not-registered/large}
ui: {footer: {left: [model], right: [model]}}
`,
    "user",
  );
  assert.equal(result.delegation.models.defaultPreset, "not-defined-here");
  assert.deepEqual(result.delegation.models.presets.fixture.slots.d1, {
    model: "not-registered/small",
  });
  assert.deepEqual(result.ui.footer, { left: ["model"], right: ["model"] });
});

test("schema diagnostics identify invalid fields without coercion, defaults or source dumps", () => {
  for (const [text, reason] of [
    ["{}", /version.*required/],
    ["version: '1'", /version.*integer/],
    ["version: 2", /version.*constant/],
    ["version: 1\ndelgation:\n  mode: lead", /line 2, column 1: delgation.*unknown field/],
    ["version: 1\ndelegation: {eagernesss: eager}", /delegation\.eagernesss.*unknown field/],
    ["version: 1\ndelegation: {mode: SECRET_VALUE}", /delegation\.mode\b/],
    ["version: 1\ndelegation: {mode: 'off'}", /delegation\.mode\b/],
    ["version: 1\ndelegation: {modes: {}}", /delegation\.modes\b/],
    ['version: 1\ndelegation: {modes: {solo: {guideline: "a\\nb"}}}', /modes\.solo\.guideline/],
    ["version: 1\nui: {borderLabels: 'false'}", /ui\.borderLabels.*boolean/],
    ["version: 1\ndelegation: {capacity: {maxQueuedRuns: 0}}", /maxQueuedRuns.*>= 1/],
    [
      "version: 1\ndelegation: {models: {presets: {demo: {version: 1, slots: {}}}}}",
      /presets\.demo\.version.*string/,
    ],
    [
      'version: 1\ndelegation:\n  models:\n    presets:\n      off:\n        version: "1"',
      /line 5, column 7: delegation\.models\.presets\.off\b/,
    ],
    ['version: 1\n"SECRET_VALUE\\n": true', /unknown field/],
  ]) {
    rejects(text, "user", reason);
  }
});

test("YAML guardrails reject unsafe syntax with scoped locations", () => {
  for (const [text, reason] of [
    ["version: 1\nui: [SECRET_VALUE", /invalid YAML syntax/],
    ["version: 1\n---\nversion: 1", /exactly one YAML document/],
    ["version: 1\n...\n---\nversion: 1", /exactly one YAML document/],
    ["version: 1\n%YAML 1.1\n", /invalid YAML syntax|YAML 1\.2 version directive/],
    ["version: 1\n...\n%YAML 1.1\n", /YAML 1\.2 version directive/],
    ["%YAML 1.1\n---\nversion: 1", /YAML 1\.2 version directive/],
    ["%YAML 1.2\n%YAML 1.2\n---\nversion: 1", /line 2, column 1: duplicate YAML version directive/],
    ["%TAG ! tag:example.test,2026:\n---\nversion: 1", /YAML 1\.2 version directive/],
    ["version: 1\n%YAML 1.2\n", /invalid YAML syntax|directive must precede a document/],
    ["version: 1\n...\n%YAML 1.2\n", /directive must precede a document/],
    ['version: 1\nui: {beerMugs: false, "beerMugs": true}', /duplicate YAML mapping key/],
    ["version: &n 1", /anchors/],
    ["version: *n", /aliases/],
    ["version: !!int 1", /tags/],
    ["version: !SECRET_VALUE 1", /tags/],
    ["version: .nan", /JSON-compatible YAML scalar/],
    ["version: 1e999", /JSON-compatible YAML scalar/],
    ['version: "\\uD800"', /JSON-compatible YAML scalar/],
    ["version: 1\n#\uD800", /printable UTF-8 YAML text/],
  ]) {
    rejects(text, "user", reason);
  }
});

test("keys are rejected before JavaScript can stringify or special-case them", () => {
  for (const key of ["false", "1", "null", "[one, two]"]) {
    rejects(
      `version: 1\ndelegation:\n  capacity:\n    byProvider: { ${key}: 2 }`,
      "user",
      /line 4, column \d+: YAML mapping keys must be strings/,
    );
  }
  for (const key of ["__proto__", "constructor", "prototype", "<<", '"\\u003c<"']) {
    rejects(
      `version: 1\nui: { ${key}: false }`,
      "workspace",
      /line 2, column \d+: unsafe YAML mapping key/,
    );
  }
});

test("input bytes (including multibyte comments), depth and collection size are bounded", () => {
  rejects(`version: 1\n# ${"中".repeat(350_000)}`, "user", /1048576 UTF-8 bytes/);
  rejects(
    `version: 1\nui: ${"[".repeat(256)}false${"]".repeat(256)}`,
    "user",
    /maximum YAML depth/,
  );
  rejects(
    `version: 1\nui: [${"false,".repeat(1025)}false]`,
    "user",
    /maximum YAML collection size/,
  );

  const providers = Array.from({ length: 1024 }, (_, i) => `p${i}: 1`).join(", ");
  const prefix = "version: 1\ndelegation:\n  capacity:\n    byProvider: { ";
  const allowed = parseSettingsDocument(`${prefix}${providers}, } # at the limit`, "user");
  assert.equal(Object.keys(allowed.delegation.capacity.byProvider).length, 1024);
  rejects(`${prefix}${providers}, extra: 1 }`, "user", /maximum YAML collection size/);
});
