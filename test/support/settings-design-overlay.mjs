// Exercise production projections without filesystem admission or the editor
// schema. Only Steward's packaged defaults come from disk; the caller supplies
// both settings texts and the trust decision.
import { join } from "node:path";
import {
  resolveDelegationSettings,
  selectFreshPreset,
} from "../../packages/steward/settings/delegation.ts";
import { packagedModes } from "../../packages/steward/runtime/packaged-modes.ts";
import { resolveFooterSettings } from "../../packages/lantern/settings/footer.ts";
import { parseSettingsLayers } from "../../src/settings/layers.ts";
import {
  resolveBeerMugs,
  resolveBorderLabels,
  resolveUsageThresholds,
} from "../../src/settings/ui.ts";

export { slotEffort } from "../../packages/steward/settings/delegation.ts";

export function readSettingsFixture({ agentDir, cwd, trusted, readText }) {
  const userPath = join(agentDir, "alehouse.yaml");
  const workspacePath = join(cwd, ".pi", "alehouse.yaml");
  // A lexical collision would admit project text as user settings, even when
  // untrusted. Comparing the two fixed names does not probe the filesystem.
  if (workspacePath === userPath) throw new Error("workspace: settings path equals user path");
  const layers = parseSettingsLayers({
    user: readText(userPath),
    workspace: trusted === true ? readText(workspacePath) : undefined,
  });
  const delegation = resolveDelegationSettings(layers, packagedModes());
  // Resolve the effective default as a fresh session would.
  selectFreshPreset(delegation.models);
  // A missing footer is not materialized: absence keeps Pi's footer.
  const footer = resolveFooterSettings(layers);
  return {
    delegation,
    ui: {
      ...resolveUsageThresholds(layers).thresholds,
      borderLabels: resolveBorderLabels(layers),
      beerMugs: resolveBeerMugs(layers),
      ...(footer === undefined ? {} : { footer }),
    },
  };
}
