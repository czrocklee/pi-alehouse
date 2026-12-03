import assert from "node:assert/strict";
import test from "node:test";
import { editSettingsSource } from "../../../src/settings/source-edit.ts";

const mode = ["delegation", "mode"];
const mugs = ["ui", "beerMugs"];
const preset = ["delegation", "models", "presets", "demo"];
const edit = (text, path, value) => editSettingsSource(text, "user", path, value);
const LAYOUT = /keep the file's layout and comments/;

test("a value changes only its own token, in block and flow layouts", () => {
  for (const [before, after, value] of [
    ["manual", "supervisor", "supervisor"],
    ["'manual'", "'doesn''t'", "doesn't"],
    ['"manual"', String.raw`"one\n\"two\""`, 'one\n"two"'],
  ]) {
    for (const template of [
      "﻿%YAML 1.2\r\n---\r\nversion: 1\r\ndelegation:\r\n  # choice\r\n  'mode' : VALUE   # note\r\n... # end",
      '{"version":1, "delegation": {mode: VALUE, childSkills: false,}}\n',
    ]) {
      assert.equal(
        edit(template.replace("VALUE", before), mode, value),
        template.replace("VALUE", after),
      );
    }
  }
});

test("a typed value does not keep a string's quotes, and an empty value gets one", () => {
  assert.equal(
    edit("version: 1\nui:\n  beerMugs:  # keep", mugs, true),
    "version: 1\nui:\n  beerMugs: true  # keep",
  );
  assert.equal(
    edit('version: 1\nui: {beerMugs: "no"}', mugs, true),
    "version: 1\nui: {beerMugs: true}",
  );
  assert.equal(
    edit("version: 1\nui: {beerMugs: true}", mugs, false),
    "version: 1\nui: {beerMugs: false}",
  );
});

test("a new plain string is quoted only where YAML needs it", () => {
  const path = ["delegation", "models", "defaultPreset"];
  const template = "version: 1\ndelegation: {models: {defaultPreset: VALUE}} # choice";
  for (const [value, token] of [
    ["true", '"true"'],
    ["1", '"1"'],
    ["team-1", "team-1"],
    ["a,b", '"a,b"'],
  ])
    assert.equal(
      edit(template.replace("VALUE", "off"), path, value),
      template.replace("VALUE", token),
    );
});

test("a definition edit keeps comments, key order, spelling and style", () => {
  const before = `version: 1
delegation:
  models:
    presets:
      demo:
        # version comment
        version: "\\u0031"
        slots:
          d1: {effort: high, model: 'fake/one'}  # inline
          d2: {model: fake/two}
...`;
  const value = {
    slots: { d2: { model: "fake/three" }, d1: { model: "fake/a'b", effort: "low" } },
    version: "1",
  };
  assert.equal(
    edit(before, preset, value),
    before
      .replace("fake/two", "fake/three")
      .replace("fake/one", "fake/a''b")
      .replace("effort: high", "effort: low"),
  );
  assert.throws(() => edit(before, preset, { version: "2" }), LAYOUT);
});

test("a whole preset changes models, adds efforts, and retains explicit keys", () => {
  const before = `version: 1
delegation:
  models:
    presets:
      demo:
        version: '1'
        slots:
          d1: { model: 'demo/small', } # keep d1
          d2: { effort: high , model: demo/two } # keep d2
          d3:
            model: demo/three # keep model note
          d4:
            model: demo/four
            effort: low
          d5: {model: demo/five, effort: inherit}
...`.replaceAll("\n", "\r\n");
  const value = {
    version: "1",
    slots: {
      d1: { model: "demo/one", effort: "medium" },
      d2: { model: "demo/2", effort: "high" },
      d3: { model: "demo/3", effort: "low" },
      d4: { model: "demo/four", effort: "inherit" },
      d5: { model: "demo/five", effort: "inherit" },
    },
  };
  assert.equal(
    edit(before, preset, value),
    before
      .replace("            effort: low", "            effort: inherit")
      .replace("'demo/small',", "'demo/one', effort: medium,")
      .replace("effort: high , model: demo/two", "effort: high , model: demo/2")
      .replace(
        "model: demo/three # keep model note",
        "model: demo/3 # keep model note\r\n            effort: low",
      ),
  );
  for (const slot of ["d2", "d4"]) {
    const wouldDropEffort = structuredClone(value);
    delete wouldDropEffort.slots[slot].effort;
    assert.throws(() => edit(before, preset, wouldDropEffort), LAYOUT);
  }
});

test("a new key is written as YAML after its mapping's last one, at its indentation", () => {
  for (const [text, expected] of [
    ["﻿version: 1  # header", "﻿version: 1  # header\nui:\n  beerMugs: true"],
    [
      "%YAML 1.2\r\n---\r\nversion: 1\r\n...\r\n# end",
      "%YAML 1.2\r\n---\r\nversion: 1\r\nui:\r\n  beerMugs: true\r\n...\r\n# end",
    ],
    [
      "version: 1\r\nui:\r\n    borderLabels: true",
      "version: 1\r\nui:\r\n    borderLabels: true\r\n    beerMugs: true",
    ],
    [
      "version: 1\nui:\n  borderLabels: true # inline\n\ndelegation: {}\n",
      "version: 1\nui:\n  borderLabels: true # inline\n  beerMugs: true\n\ndelegation: {}\n",
    ],
  ])
    assert.equal(edit(text, mugs, true), expected);
});

test("a new definition is block YAML at the file's indentation, its slots one per line", () => {
  const text = "version: 1\ndelegation:\n    mode: lead\n";
  const value = {
    version: "1",
    slots: {
      d1: { model: "a/one", effort: "low" },
      d2: { model: "a/two" },
      d3: { model: "a/three" },
      d4: { model: "a/four" },
      d5: { model: "a/five" },
    },
  };
  assert.equal(
    edit(text, preset, value),
    `${text}    models:
        presets:
            demo:
                version: "1"
                slots:
                    d1: { model: a/one, effort: low }
                    d2: { model: a/two }
                    d3: { model: a/three }
                    d4: { model: a/four }
                    d5: { model: a/five }
`,
  );
});

test("a new key may go before the next section's comment, never before one that may be its mapping's", () => {
  assert.equal(
    edit("version: 1\nui:\n  borderLabels: true\n\n# Delegation\ndelegation: {}\n", mugs, true),
    "version: 1\nui:\n  borderLabels: true\n  beerMugs: true\n\n# Delegation\ndelegation: {}\n",
  );
  for (const text of [
    "ui:\n  borderLabels: true\n  # note for the field above\n",
    "ui:\n  borderLabels: true\n\n    # deeper\n",
    "ui: {borderLabels: true, # commentary\n}",
  ])
    assert.throws(() => edit(`version: 1\n${text}`, mugs, true), LAYOUT);
});

test("a key ending a block sequence takes a new sibling after the sequence's comment", () => {
  const footer = [
    "version: 1",
    "ui:",
    "  footer:",
    "    left: [model]",
    "    right:",
    "      - usage",
    "      - 'health'",
  ].join("\r\n");
  for (const suffix of ["", "  # keep with health"]) {
    const end = "\r\n...";
    assert.equal(
      edit(footer + suffix + end, mugs, true),
      footer + suffix + "\r\n  beerMugs: true" + end,
    );
  }
  assert.throws(
    () => edit(footer + "\r\n      # possibly attached to the list\r\n...", mugs, true),
    LAYOUT,
  );
});

test("flow insertion keeps the other fields, braces, padding and comma", () => {
  for (const [a, b] of [
    ["{ }", "{ beerMugs: true }"],
    ["{borderLabels : false , }", "{borderLabels : false, beerMugs: true , }"],
  ])
    assert.equal(
      edit(`version: 1\nui: ${a} # section\n...`, mugs, true),
      `version: 1\nui: ${b} # section\n...`,
    );
  assert.equal(
    edit("{version: 1, ui: {}}", mode, "lead"),
    "{version: 1, ui: {}, delegation: { mode: lead }}",
  );
});

test("an edit cannot unset a key", () => {
  assert.throws(() => edit("version: 1\nui: {beerMugs: true}", mugs, undefined), LAYOUT);
});

test("unsupported styles and invalid or oversized documents are refused", () => {
  for (const [t, v, re] of [
    ["mode: >-\n    some text", "lead", LAYOUT],
    ["mode: 'two'", "one\ntwo", LAYOUT],
    ["mode: undefined\n  mode: manual", "lead", /duplicate YAML mapping key/],
  ])
    assert.throws(() => edit(`version: 1\ndelegation:\n  ${t}`, mode, v), re);
  assert.throws(() => edit("", mode, "manual"), /expected one YAML settings document/);
  const almostFull = "#".padEnd(1024 * 1024 - 11, "a") + "\nversion: 1";
  assert.throws(() => edit(almostFull, mode, "manual"), /exceeds 1048576 UTF-8 bytes/);
});
