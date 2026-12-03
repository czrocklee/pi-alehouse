import { parseSettingsEnvelope, type SettingsEnvelope } from "./document.ts";

export type SettingsLayers = Readonly<{ user?: SettingsEnvelope; workspace?: SettingsEnvelope }>;

/** Parse both admitted texts before exposing any consumer. File access and the
 * workspace trust decision belong to readSettingsFiles(), not this layer. */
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
