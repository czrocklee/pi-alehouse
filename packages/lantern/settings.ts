import { readSettingsFiles } from "../../src/shared/settings-files.mjs";
import { parseSettingsLayers } from "../../src/settings/layers.ts";
import {
  resolvePanelAppearance,
  resolveUsageThresholds,
  type PanelAppearanceSettings,
} from "../../src/settings/ui.ts";
import { resolveFooterSettings } from "./settings/footer.ts";
import type { FooterRecipe } from "./settings/footer-recipe.ts";

export type { FooterPart, FooterRecipe } from "./settings/footer-recipe.ts";

export type { UsageThresholds } from "../../src/settings/ui.ts";

type LanternSettings = ReturnType<typeof resolveUsageThresholds> & {
  footer?: FooterRecipe | false;
  /** Absent when invalid: the current panel appearance stays. */
  appearance?: PanelAppearanceSettings;
  footerWarning?: string;
  appearanceWarning?: string;
};

/** Read one pair of admitted files. A bad envelope rejects the pair; unrelated
 * projections (including an invalid footer vs. appearance) remain independent. */
export function readLanternSettings(
  location: Parameters<typeof readSettingsFiles>[0],
): LanternSettings {
  let files: ReturnType<typeof readSettingsFiles>;
  try {
    files = readSettingsFiles(location);
  } catch {
    throw new Error(
      "Cannot read alehouse.yaml: check the user and trusted workspace settings paths.",
    );
  }
  const layers = parseSettingsLayers(files);
  const settings: LanternSettings = resolveUsageThresholds(layers);
  try {
    settings.footer = resolveFooterSettings(layers);
  } catch (error) {
    // The projection only reports schema-authored field names, not input text.
    settings.footerWarning = error instanceof Error ? error.message : "Invalid ui.footer";
  }
  try {
    settings.appearance = resolvePanelAppearance(layers);
  } catch (error) {
    settings.appearanceWarning = error instanceof Error ? error.message : "Invalid ui.borderLabels";
  }
  return settings;
}
