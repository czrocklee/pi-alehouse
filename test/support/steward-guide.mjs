import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Marked } from "marked";

const settings = "docs/reference/settings";
const source = join(import.meta.dirname, "../..", settings);

export function checkSettingsFiles(report, lib, userPath) {
  const paths = report
    .split("\n")
    .slice(-3)
    .map((line) => {
      const [, label, path] = /^([^:]+): (.+)$/u.exec(line) ?? assert.fail(line);
      return [label, JSON.parse(path)];
    });
  const docs = join(lib, settings);
  assert.deepEqual(paths, [
    ["Configuration guide", join(docs, "delegation.md")],
    ["JSON Schema", join(docs, "alehouse.schema.json")],
    ["User settings", userPath],
  ]);
  const checkedCopy = (name) => {
    const path = join(docs, name);
    const bytes = readFileSync(path);
    assert(bytes.equals(readFileSync(join(source, name))), `${path} differs from source`);
    return bytes;
  };
  checkedCopy("alehouse.schema.json");
  return checkedCopy("delegation.md").toString("utf8");
}

export function guideExample(markdown = readFileSync(join(source, "delegation.md"), "utf8")) {
  assert.match(markdown, /\]\((?:\.\/)?alehouse\.schema\.json\)/u);
  const blocks = new Marked().lexer(markdown).filter((token) => token.type === "code");
  const example = (lang, marker) => {
    const matches = blocks.filter((block) => block.lang === lang && block.text.includes(marker));
    assert.equal(matches.length, 1, `Expected one ${lang} example containing ${marker}`);
    return matches[0].text;
  };
  return {
    template: example("yaml", "ROLE_NAME"),
    status: JSON.parse(example("json", '"summarizer"')),
  };
}
