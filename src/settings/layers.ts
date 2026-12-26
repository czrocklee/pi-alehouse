import { parseSettingsEnvelope, type SettingsEnvelope } from "./document.ts";

export type SettingsLayers = Readonly<{ user?: SettingsEnvelope; workspace?: SettingsEnvelope }>;

/** Read an own key path through settings mappings. Sequences and inherited
 * names never supply defaults or workspace overrides. */
export function settingsLeaf(
  layer: SettingsEnvelope | undefined,
  path: readonly string[],
): unknown {
  let value: unknown = layer;
  for (const key of path) {
    if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, key))
      return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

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
