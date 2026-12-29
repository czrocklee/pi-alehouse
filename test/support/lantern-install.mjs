import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "./package-fixture.mjs";
import { piVersion } from "./pi-baseline.mjs";

// Pi supplies the plugin's peers through its loader, not the consumer's node_modules.
export function checkLanternInstall(consumer, host, env, timeout) {
  for (const [file, dir] of [
    ["lantern-consumer.mjs", host],
    ["product-offline-guard.mjs", host],
    ["joinery-format-consumer.mjs", consumer],
  ])
    copyFileSync(new URL(`../../scripts/checks/${file}`, import.meta.url), join(dir, file));

  const workspace = join(consumer, ".pi", "alehouse.yaml");
  const workspaceYaml = "version: 1\nui:\n  footer: { left: [location], right: [] }\n";
  mkdirSync(join(consumer, ".pi"));
  writeFileSync(workspace, workspaceYaml);
  const labelsPi = join(consumer, "labels-workspace", ".pi");
  mkdirSync(labelsPi, { recursive: true });
  const labelsFile = join(labelsPi, "alehouse.yaml");
  // Steward's beer-mug field is not Lantern's: it must not veto the valid Inset placement.
  const labelsYaml = "version: 1\nui:\n  borderLabels: false\n  beerMugs: not-a-boolean\n";
  writeFileSync(labelsFile, labelsYaml);

  const output = run(
    process.execPath,
    ["--no-global-search-paths", join(host, "lantern-consumer.mjs"), piVersion],
    consumer,
    env,
    timeout,
  );
  assert.match(
    output,
    /^Installed Lantern without Hearth or Steward:/m,
    "Lantern fixture did not finish",
  );
  assert.equal(readFileSync(workspace, "utf8"), workspaceYaml);
  assert.equal(readFileSync(labelsFile, "utf8"), labelsYaml);
  return output;
}
