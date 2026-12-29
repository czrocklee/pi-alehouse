import "./product-offline-guard.mjs";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const consumer = realpathSync(import.meta.dirname);
const demo = join(consumer, "demo.mjs");
const hearth = join(consumer, "node_modules/@pi-alehouse/hearth");
const coreDir = join(hearth, "lib/packages/hearth/core") + sep;
const coreURL = pathToFileURL(coreDir).href;
const missingPeers = new Set();
registerHooks({
  resolve(specifier, context, nextResolve) {
    // Core callbacks can still run after the root import, even at beforeExit.
    const fromCore = context.parentURL?.startsWith(coreURL);
    const allowed = fromCore ? coreDir : hearth + sep;
    try {
      const resolved = nextResolve(specifier, context);
      if (!resolved.url.startsWith("node:")) {
        const file = realpathSync(fileURLToPath(resolved.url));
        assert(
          file.startsWith(allowed) || (!fromCore && file === demo),
          `Outside ${allowed}: ${file}`,
        );
      }
      return resolved;
    } catch (error) {
      if (fromCore) {
        process.exitCode = 1;
        console.error(`Unexpected Hearth core import: ${specifier}`);
      } else if (error.code === "ERR_MODULE_NOT_FOUND") missingPeers.add(specifier);
      throw error;
    }
  },
});
await import("./demo.mjs");
const core = await import("@pi-alehouse/hearth/core");
const ledger = {
  total: { input: 13, output: 16, cache_read: 22, cache_write: 0, cost: 0.75 },
  partial: ["cache_write"],
  byModel: {
    "local/first": { input: 13, output: 16, cache_read: 22, cache_write: 0, cost: 0.75 },
  },
};
assert.equal(core.reported(ledger, "cost"), 0.75);
assert.equal(core.reported(ledger, "cache_write"), undefined);
assert.equal(core.reported(undefined, "input"), undefined);
assert.deepEqual(core.boundedOutput("hello", 64), {
  text: "hello",
  total_chars: 5,
  truncated: false,
});

// Only the runtime root needs the host's peers.
assert.equal(missingPeers.size, 0, "Missing dependency before loading the Hearth root");
await assert.rejects(import("@pi-alehouse/hearth"), { code: "ERR_MODULE_NOT_FOUND" });
assert(missingPeers.size > 0, "Expected a missing host peer");
for (const specifier of missingPeers)
  assert.match(
    specifier,
    /^(?:@earendil-works\/pi-(?:ai|coding-agent)|typebox)(?:\/|$)/u,
    `Unexpected Hearth root import: ${specifier}`,
  );
for (const subpath of [
  "model-tools",
  "lib/packages/hearth/core/owner-controller.js",
  "lib/packages/hearth/runtime/session.js",
  "core/model-tools.ts",
]) {
  await assert.rejects(import("@pi-alehouse/hearth/" + subpath), {
    code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
  });
}
console.log("Installed Hearth core without Pi: strict types, Owner Run, drain and shutdown passed");
