import { readFileSync } from "node:fs";
import { parseSettingsEnvelope } from "../../../src/settings/document.ts";
import { readPackagedModes, type PackagedModes } from "../settings/delegation.ts";

const source = new URL("../defaults.yaml", import.meta.url);
let packaged: PackagedModes | undefined;

/** Steward's `defaults.yaml`, shipped beside its modules: read once and
 * checked by the rules for a user's file. A missing or invalid file is a
 * broken install, and every delegation read fails with it. */
export function packagedModes(): PackagedModes {
  if (packaged) return packaged;
  let text: string;
  try {
    text = readFileSync(source, "utf8");
  } catch {
    // Native errors carry OS paths.
    throw new Error("packaged settings: defaults.yaml: unreadable");
  }
  return (packaged = readPackagedModes(parseSettingsEnvelope(text, "packaged")));
}
