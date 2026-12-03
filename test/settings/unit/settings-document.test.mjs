import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { parseSettingsEnvelope } from "../../../src/settings/document.ts";

function rejects(text, reason, scope = "user") {
  assert.throws(
    () => parseSettingsEnvelope(text, scope),
    (error) => {
      assert.match(
        error.message,
        new RegExp(`^${scope} settings at line [1-9]\\d*, column [1-9]\\d*:`),
      );
      assert.match(error.message, reason);
      assert.ok(error.message.length < 256);
      assert.doesNotMatch(error.message, /[\r\n]|PRIVATE_VALUE/);
      return true;
    },
  );
}

test("the settings envelope is minimal and takes a closed scope", () => {
  for (const scope of ["user", "workspace", "packaged"]) {
    assert.deepEqual(parseSettingsEnvelope("version: 1\n", scope), { version: 1 });
  }
  for (const scope of [undefined, null, {}, "global", "PRIVATE_VALUE"]) {
    assert.throws(
      () => parseSettingsEnvelope("version: 1", scope),
      /^Error: settings scope: expected "user", "workspace" or "packaged"$/,
    );
  }
  rejects(Buffer.from("version: 1"), /expected UTF-8 YAML text/);
});

test("dependency debug flags fail closed without logging settings text", () => {
  const parserUrl = new URL("../../../src/settings/document.ts", import.meta.url);
  const script = `
    import assert from "node:assert/strict";
    import { parseSettingsEnvelope } from ${JSON.stringify(parserUrl.href)};
    assert.throws(() => parseSettingsEnvelope("version: 1\\nui: an ordinary note", "workspace"), {
      message: "workspace settings at line 1, column 1: YAML debug logging must be disabled (LOG_TOKENS and LOG_STREAM)",
    });
  `;
  for (const flag of ["LOG_TOKENS", "LOG_STREAM"]) {
    const result = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
      env: { [flag]: "0" }, // Truthy; give only the isolated child this environment.
      encoding: "utf8",
      timeout: 5000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  }
});

test("YAML 1.2 keeps authored JSON-compatible values, BOM and CRLF are accepted", () => {
  const text = [
    "\uFEFF%YAML 1.2 # 注释",
    "---",
    "version: 1",
    "delegation:",
    '  values: {"1": [false, null, "false", yes, off, 2.5], "null": ~}',
    "ui: |-",
    "  Literal !tag *alias &anchor ---, not syntax",
    "...",
  ].join("\r\n");
  assert.deepEqual(parseSettingsEnvelope(text, "user"), {
    version: 1,
    delegation: { values: { 1: [false, null, "false", "yes", "off", 2.5], null: null } },
    ui: "Literal !tag *alias &anchor ---, not syntax",
  });
  assert.deepEqual(parseSettingsEnvelope('{"version": 1, "ui": []}', "user"), {
    version: 1,
    ui: [],
  });
});

test("plain and single-quoted multiline scalars have bounded continuation indentation", () => {
  for (const quote of ["", "'"]) {
    const text = (spaces) =>
      `version: 1\r\nui: ${quote}first line\r\n${" ".repeat(spaces)}second line${quote}`;
    assert.deepEqual(parseSettingsEnvelope(text(128), "user"), {
      version: 1,
      ui: "first line second line",
    });
    rejects(text(129), /line 3, column 129: maximum YAML scalar continuation indentation is 128/);
  }
});

test("consumers, not the envelope, own section shapes, fields and scope exclusions", () => {
  const text = `version: 1
delegation: {capacity: {}, unrecognized: []}
ui: {footer: false}
`;
  const expected = {
    version: 1,
    delegation: { capacity: {}, unrecognized: [] },
    ui: { footer: false },
  };
  for (const scope of ["user", "workspace"]) {
    assert.deepEqual(parseSettingsEnvelope(text, scope), expected);
    assert.deepEqual(parseSettingsEnvelope("version: 1\ndelegation: false", scope), {
      version: 1,
      delegation: false,
    });
  }
});

test("a missing or malformed root, wrong version or unknown root field rejects the envelope", () => {
  for (const text of ["", "# no document", "\uFEFF# no document"]) {
    rejects(text, /expected one YAML settings document/);
  }
  for (const text of ["null", "- version: 1", "settings"]) {
    rejects(text, /expected a YAML mapping at the settings root/);
  }
  rejects("{}", /version is required/);
  for (const value of ["'1'", "true", "null", "2", "{}", "[1]", "PRIVATE_VALUE"]) {
    rejects(`version: ${value}`, /line 1, column 10: version must be the number 1/);
  }
  for (const key of ["PRIVATE_VALUE", '"PRIVATE_VALUE\\n"', "codex", "toString"]) {
    rejects(
      `version: 1\r\n${key}: false`,
      /line 2, column 1: unknown settings root field/,
      "workspace",
    );
  }
});

test("YAML syntax and stream restrictions report scoped positions without source snippets", () => {
  const invalid = [
    ["version: 1\nui: [PRIVATE_VALUE", /line 2, column \d+: invalid YAML syntax/],
    ["version: 1\n---\nversion: 1", /line 2, column 1: expected exactly one YAML document/],
    ["version: 1\n...\n---\nversion: 1", /expected exactly one YAML document/],
    ["%YAML 1.1\n---\nversion: 1", /only a YAML 1\.2 version directive/],
    ["%TAG ! tag:PRIVATE_VALUE\n---\nversion: 1", /only a YAML 1\.2 version directive/],
    ["%YAML 1.2\n%YAML 1.2\n---\nversion: 1", /line 2, column 1: duplicate YAML version directive/],
    ["version: 1\n...\n%YAML 1.2\n", /line 3, column 1: version directive must precede a document/],
    ["version: &PRIVATE_VALUE 1", /line 1, column 10: YAML anchors are not allowed/],
    ["version: 1\nui: {a: &n}", /YAML anchors are not allowed/],
    ["version: 1\nui: [*PRIVATE_VALUE]", /YAML aliases are not allowed/],
    ["version: !!int 1", /line 1, column 10: YAML tags are not allowed/],
    ["version: 1\nui: {!PRIVATE_VALUE a: 1}", /YAML tags are not allowed/],
    ["version: 1\nui: [! false]", /YAML tags are not allowed/],
    ["version: 1\n# PRIVATE_VALUE\u0000", /line 2, column 16: expected printable UTF-8 YAML text/],
    ["version: 1\n#\uD800", /expected printable UTF-8 YAML text/],
  ];
  for (const [text, reason] of invalid) rejects(text, reason);
});

test("string keys are checked before conversion, even inside an unrelated section", () => {
  for (const key of ["1", "true", "null", "[one, two]", "{a: b}"]) {
    rejects(
      `version: 1\nui: [{ ${key}: 2 }]`,
      /line 2, column \d+: YAML mapping keys must be strings/,
    );
  }
  for (const key of ["__proto__", "constructor", "prototype", "<<", '"\\u003c<"']) {
    rejects(`version: 1\nui: [{ ${key}: 2 }]`, /line 2, column \d+: unsafe YAML mapping key/);
  }
  rejects('version: 1\n"version": 1', /line 2, column 1: duplicate YAML mapping key/);
  rejects(
    'version: 1\nui:\n  PRIVATE_VALUE: 1\n  "\\u0050RIVATE_VALUE": 2',
    /line 4, column 3: duplicate YAML mapping key/,
  );
});

test("resolved YAML scalars must be JSON-compatible", () => {
  for (const scalar of [".inf", "-.inf", ".nan", "1e999", '"\\uD800"']) {
    rejects(`version: 1\nui: [${scalar}]`, /expected a JSON-compatible YAML scalar/);
  }
  assert.deepEqual(parseSettingsEnvelope('version: 1\nui: "\\uD83D\\uDE00"', "user"), {
    version: 1,
    ui: "😀",
  });
});

test("a nonintegral YAML spelling cannot round into the safe integer range", () => {
  const rounded = /nonintegral YAML scalar rounds to a safe integer/;
  for (const version of ["1.00000000000000001", ".99999999999999999", "100000000000000001e-17"]) {
    rejects(`version: ${version}`, rounded);
  }
  rejects(
    "version: 1\ndelegation:\n  capacity:\n    maxQueuedRuns: 9.0071992547409911e15",
    /line 4, column 20: nonintegral YAML scalar rounds to a safe integer/,
  );
  for (const underflow of ["1e-400", "-.5e-999999999999999999999999"]) {
    rejects(`version: 1\nui: [${underflow}]`, rounded, "workspace");
  }
});

test("integral equivalents, ordinary fractions, and quoted strings retain YAML 1.2 semantics", () => {
  for (const version of ["1.0", "10e-1", "+.01E+2", "100.000e-2", "0x1", "0o1"]) {
    assert.deepEqual(parseSettingsEnvelope(`version: ${version}`, "user"), { version: 1 });
  }
  const result = parseSettingsEnvelope(
    `version: 1
delegation:
  capacity: { maxQueuedRuns: 120.00e-1 }
  models: { presets: { demo: { version: "1.00000000000000001" } } }
ui: [.000E-600, -0.0, 2.5]
`,
    "user",
  );
  assert.deepEqual(result, {
    version: 1,
    delegation: {
      capacity: { maxQueuedRuns: 12 },
      models: { presets: { demo: { version: "1.00000000000000001" } } },
    },
    ui: [0, -0, 2.5],
  });
});

test("input byte size, collection depth and item count have hard limits", () => {
  const atLimit = `version: 1\n# ${"中".repeat(349_520)}abc`;
  assert.equal(Buffer.byteLength(atLimit), 1024 * 1024);
  assert.deepEqual(parseSettingsEnvelope(atLimit, "user"), { version: 1 });
  rejects(`${atLimit}a`, /exceeds 1048576 UTF-8 bytes/);

  const nested = (count, prefix = "[") =>
    `version: 1\nui: ${prefix.repeat(count)}0${"]".repeat(count)}`;
  parseSettingsEnvelope(nested(31), "user");
  rejects(nested(32), /maximum YAML depth is 32/);
  parseSettingsEnvelope(nested(15, "[k: "), "user");
  rejects(nested(16, "[k: "), /maximum YAML depth is 32/);

  const pairs = Array.from({ length: 1024 }, (_, i) => `k${i}: 1`).join(", ");
  const result = parseSettingsEnvelope(`version: 1\nui: {${pairs}, } # trailing trivia`, "user");
  assert.equal(Object.keys(result.ui).length, 1024);
  rejects(`version: 1\nui: {${pairs}, extra: 1}`, /maximum YAML collection size is 1024/);
  rejects(`version: 1\nui: [${"false,".repeat(1024)}true]`, /maximum YAML collection size is 1024/);
});

test("lexing counts comments and newlines against the parser budget", () => {
  // The header consumes eight lexemes. Each comment line adds two.
  const atLimit = `version: 1\n${"# a note\n".repeat(32_764)}`;
  assert.deepEqual(parseSettingsEnvelope(atLimit, "user"), { version: 1 });
  rejects(`${atLimit}# another note\n`, /line 32766, column 1: YAML text exceeds 65536 lexemes/);
});

test("parser stack allows 32 block collection levels and rejects excess before composition", () => {
  const indent = (depth) => "  ".repeat(depth);
  const nested = (levels) => {
    const lines = Array.from({ length: levels }, (_, i) => `${indent(i + 1)}-`);
    return ["version: 1", "ui:", ...lines, `${indent(levels + 1)}false`].join("\n");
  };
  parseSettingsEnvelope(nested(31), "user");
  rejects(nested(33), /maximum YAML depth is 32 \(parser stack limit: 34\)/);
});
