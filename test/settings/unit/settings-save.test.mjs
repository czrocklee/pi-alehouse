import assert from "node:assert/strict";
import test from "node:test";
import { settingsLeaf } from "../../../src/settings/layers.ts";
import { editSettings, SettingsSaveError } from "../../../src/settings/save.ts";

const MODE = ["delegation", "mode"];
/** A refusal of this kind, in exactly these words. */
const refused = (message) => (error) =>
  error instanceof SettingsSaveError && error.message === message;
const user = "# mine\nversion: 1\ndelegation:\n  mode: lead # usual\n";
const files = (text = user, workspace = undefined) => ({ user: text, workspace });
const save = (options) =>
  editSettings({
    writer: "steward",
    scope: "user",
    files: files(),
    changes: [{ path: MODE, value: "supervisor" }],
    validate() {},
    ...options,
  });

test("a save changes the reviewed values and nothing else", () => {
  const seen = [];
  const { text, layers } = save({ validate: (next, current) => seen.push([next, current]) });
  assert.equal(text, "# mine\nversion: 1\ndelegation:\n  mode: supervisor # usual\n");
  assert.equal(settingsLeaf(layers.user, MODE), "supervisor");
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0].user.delegation.mode, "supervisor", "validate sees the proposed edit");
  assert.equal(seen[0][1].user.delegation.mode, "lead", "validate sees the files before too");
});

test("a missing file starts from a version line", () => {
  const empty = { user: undefined, workspace: undefined };
  const { text } = save({ files: empty });
  assert.equal(text, "version: 1\ndelegation:\n  mode: supervisor\n");
});

test("a writer saves only its own values", () => {
  assert.throws(
    () => save({ changes: [{ path: ["ui", "borderLabels"], value: false }] }),
    refused("ui.borderLabels is not steward's."),
  );
  assert.throws(
    () => save({ changes: [{ path: ["delegation", "roles", "scout"], value: {} }] }),
    refused("delegation.roles.scout is not steward's."),
  );
  assert.throws(
    () => save({ changes: [{ path: ["delegation", "enabled"], value: true }] }),
    refused("delegation.enabled is not steward's."),
  );
  assert.throws(() => save({ changes: [] }), refused("Nothing to save."));
});

test("an edit preserves another product's settings and layout", () => {
  const other = `${user}ui:\n  footer: {left: [model], right: []} # Lantern\n`;
  assert.equal(save({ files: files(other) }).text, other.replace("mode: lead", "mode: supervisor"));
});

test("an invalid file, a layout the edit cannot keep and invalid settings refuse in words", () => {
  assert.throws(
    () => save({ files: files("version: 2\n") }),
    refused(
      "Fix the settings first: user settings at line 1, column 10: version must be the number 1.",
    ),
  );
  const folded = "version: 1\ndelegation:\n  mode: >-\n    lead\n";
  assert.throws(
    () => save({ files: files(folded) }),
    refused(
      "Cannot save delegation.mode without changing the file's layout or comments; edit the file instead.",
    ),
  );
  assert.throws(
    () =>
      save({
        validate() {
          throw new Error("effective: delegation.mode: not a mode");
        },
      }),
    refused("The saved settings would be invalid: effective: delegation.mode: not a mode."),
  );
});
