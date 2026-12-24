import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkLibraryPairs, readLibraryPairs } from "../../support/shared-library-types.mjs";

const load = (root) =>
  readLibraryPairs(fileURLToPath(new URL(`../../../${root}/`, import.meta.url)));
const sharedPairs = load("src/shared");
const panelPairs = load("packages/joinery/internal");
function mutate(pairs, fixture, name, field, from, to) {
  const pair = pairs.find((candidate) => candidate.name === name);
  assert(pair?.[field].includes(from), `mutation target disappeared: ${name} ${from}`);
  const fixtureName = `contract-probe-${fixture}`;
  assert(!pairs.some((candidate) => candidate.name === fixtureName), fixtureName);
  return { ...pair, name: fixtureName, [field]: pair[field].replace(from, to) };
}

for (const [root, pairs, count] of [
  ["src/shared", sharedPairs, 7],
  ["packages/joinery/internal", panelPairs],
])
  test(`all JS bodies and separately resolved declarations agree in ${root}`, () => {
    if (count !== undefined) assert.equal(pairs.length, count);
    assert.deepEqual(checkLibraryPairs(pairs), []);
  });

test("shared declaration guard rejects each independent contract and JavaScript body mutation", () => {
  const probe = (...args) => mutate(sharedPairs, ...args);
  // One compiler program loads the ambient types once. Each mutation gets its
  // own module pair; any sibling imports still see the unmodified library.
  const contracts = [
    probe("output-type", "usage-attribution", "declaration", "cost: number", "cost: string"),
    probe(
      "reader-input",
      "usage-attribution",
      "declaration",
      "readUsageAttribution(usage: unknown)",
      "readUsageAttribution(usage: number)",
    ),
    probe(
      "any-return",
      "usage-attribution",
      "declaration",
      "{ totals: UsageTotals; rows: Share[]; partial: PartialUsageComponent[] }",
      "any",
    ),
    probe(
      "optional-option",
      "usage-figures",
      "declaration",
      "promptPartial?: boolean;",
      "promptPartial?: boolean; minimum?: number;",
    ),
    probe(
      "protocol-literal",
      "overlay-protocol",
      "implementation",
      "pi-alehouse:lantern:footer-click:v1",
      "fixture:overlay-drift",
    ),
    probe(
      "extra-export",
      "overlay-protocol",
      "implementation",
      "export const FOOTER_INDICATOR_CLICK_EVENT",
      "export const extra = 1;\nexport const FOOTER_INDICATOR_CLICK_EVENT",
    ),
  ];
  const body = probe(
    "body-return",
    "settings-files",
    "implementation",
    "return { text: utf8.decode(first) };",
    "return { text: 17 };",
  );
  const failures = checkLibraryPairs([...sharedPairs, ...contracts, body]);
  for (const { name } of contracts) {
    assert.equal(
      failures.filter(
        (failure) =>
          /contracts\.mts.*TS2344/.test(failure) &&
          failure.includes(`typeof import("./implementation/${name}.mjs")`),
      ).length,
      1,
      `Expected a contract mismatch for ${name}:\n${failures.join("\n")}`,
    );
  }
  assert.equal(
    failures.filter((failure) =>
      /implementation\/contract-probe-body-return\.mjs.*TS2322/.test(failure),
    ).length,
    1,
    failures.join("\n"),
  );
  // The body-only probe must fail checkJs without also mismatching its API.
  assert.equal(failures.length, contracts.length + 1, failures.join("\n"));
});

test("Joinery guard compares the declared API and checks JS bodies with local siblings", () => {
  const contract = mutate(
    panelPairs,
    "dock-rows",
    "dock",
    "declaration",
    "DOCK_BOTTOM_ROWS: 1",
    "DOCK_BOTTOM_ROWS: 2",
  );
  const body = mutate(
    panelPairs,
    "stack-room",
    "dock",
    "implementation",
    "return Math.max(0, renderer.terminal.rows - below);",
    'return "no room";',
  );
  const failures = checkLibraryPairs([...panelPairs, contract, body]);
  assert.equal(failures.length, 2, failures.join("\n"));
  assert(
    failures.some((failure) =>
      /contracts\.mts.*TS2344.*\n.*contract-probe-dock-rows/.test(failure),
    ),
  );
  assert(
    failures.some((failure) =>
      /implementation\/contract-probe-stack-room\.mjs.*TS2322/.test(failure),
    ),
  );
});

test("module discovery fails on missing or orphan declarations instead of skipping a pair", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "pi-shared-pairs-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  assert.throws(() => readLibraryPairs(directory), /No JavaScript implementations/);
  writeFileSync(join(directory, "example.mjs"), "export const value = 1;");
  assert.throws(() => readLibraryPairs(directory), /paired declaration/);
  writeFileSync(join(directory, "example.d.mts"), "export const value: 1;");
  assert.deepEqual(checkLibraryPairs(readLibraryPairs(directory)), []);
  writeFileSync(join(directory, "orphan.d.mts"), "export const value: 1;");
  assert.throws(() => readLibraryPairs(directory), /paired declaration/);
});
