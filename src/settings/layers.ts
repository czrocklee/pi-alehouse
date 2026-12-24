import { parseSettingsEnvelope, type SettingsEnvelope } from "./document.ts";

export type SettingsLayers = Readonly<{ user?: SettingsEnvelope; workspace?: SettingsEnvelope }>;

/** Return neither layer if either envelope is invalid. The caller supplies
 * Pi's trust decision to readSettingsFiles() before parsing. */
export function parseSettingsLayers(files: {
  user: string | undefined;
  workspace: string | undefined;
}): SettingsLayers {
  return {
    user: files.user === undefined ? undefined : parseSettingsEnvelope(files.user, "user"),
    workspace:
      files.workspace === undefined
        ? undefined
        : parseSettingsEnvelope(files.workspace, "workspace"),
  };
}
