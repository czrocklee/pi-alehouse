import { invalid } from "../../../src/settings/fields.ts";
import type { SettingsLayers } from "../../../src/settings/layers.ts";
import { uiFields } from "../../../src/settings/ui.ts";
import { FooterStatusError, parseFooterSetting, type FooterRecipe } from "./footer-recipe.ts";

/** Absence and false both keep Pi's footer; false says so explicitly. Neither
 * result mounts anything. */
export function resolveFooterSettings({
  user,
  workspace,
}: SettingsLayers): FooterRecipe | false | undefined {
  const u = uiFields(user?.ui, "user");
  const w = uiFields(workspace?.ui, "workspace");
  if (Object.hasOwn(w, "footer")) invalid("workspace", "ui.footer", "field is user-only");
  if (!Object.hasOwn(u, "footer")) return undefined;
  try {
    return parseFooterSetting(u.footer);
  } catch (error) {
    // Both reasons are fixed text; neither quotes the recipe.
    if (error instanceof FooterStatusError)
      invalid(
        "user",
        "ui.footer",
        "a status part needs a non-reserved key of 1-128 UTF-16 code units without whitespace or control characters",
      );
    invalid("user", "ui.footer", "expected false or a nonempty recipe with valid, distinct parts");
  }
}
