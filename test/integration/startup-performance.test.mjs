// Native module identity/isolation only: no CLI, model, network or approval.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { ChildWebModules } from "../../dist/orchestration/runtime/child-web.js";
import { loadParentWeb } from "../../dist/orchestration/runtime/parent-web.js";
import { nativeWebLoader } from "../../dist/orchestration/runtime/web-entry.js";

test("parent native web imports the supplied host values without sharing child module state", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "alehouse-parent-web-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, "web");
  mkdirSync(directory);
  writeFileSync(join(directory, "package.json"), '{"type":"module"}');
  const entry = join(directory, "index.js");
  writeFileSync(
    entry,
    `import { marker } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
let calls = 0;
export default function () { return { marker, Text, Type, calls: ++calls,
  compat: () => import("@earendil-works/pi-ai/compat"),
  unsupplied: () => import("@earendil-works/pi-agent-core") }; }
`,
  );
  const marker = {},
    text = {},
    type = {},
    complete = () => {};
  const modules = {
    "@earendil-works/pi-coding-agent": { marker },
    "@earendil-works/pi-tui": { Text: text },
    typebox: { Type: type },
    "@earendil-works/pi-ai/compat": { complete },
  };
  const load = nativeWebLoader(modules);
  const parent = await loadParentWeb(entry, modules);
  assert.equal(parent, await load(pathToFileURL(entry).href), "parent returns the raw namespace");
  const first = parent.default();
  assert.equal(first.marker, marker);
  assert.equal(first.Text, text);
  assert.equal(first.Type, type);
  assert.equal((await first.compat()).complete, complete);
  await assert.rejects(first.unsupplied(), /pi-agent-core, which Alehouse does not supply/);
  assert.equal(await loadParentWeb(entry, { ...modules }), parent, "one stable parent namespace");
  const children = new ChildWebModules(entry, load);
  const a = await children.acquire(),
    b = await children.acquire();
  assert.notEqual(a.factory, parent.default);
  assert.notEqual(b.factory, parent.default);
  assert.notEqual(a.factory, b.factory);
  assert.equal(a.factory().calls, 1);
  assert.equal(b.factory().calls, 1);
  assert.equal(parent.default().calls, 2, "child acquisition never resets parent state");
  a.release();
  const reused = await children.acquire();
  assert.equal(reused.factory, a.factory);
  assert.equal(reused.factory().calls, 2);
  reused.release();
  b.release();
});

test("the raw loader accepts a namespace without a factory; parent and scout entry reject it", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "alehouse-invalid-web-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = join(root, "invalid.mjs");
  writeFileSync(entry, "export const notAFactory = true;");
  const load = nativeWebLoader({});
  assert.equal((await load(pathToFileURL(entry).href)).notAFactory, true);
  const missing = {
    name: "AssertionError",
    code: "ERR_ASSERTION",
    message: "pi-web-access has no extension factory",
  };
  await assert.rejects(loadParentWeb(entry, {}), missing);
  await assert.rejects(new ChildWebModules(entry, load).acquire(), missing);
});
