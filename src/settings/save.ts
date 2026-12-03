import { isDeepStrictEqual } from "node:util";
import { parseSettingsEnvelope, type SettingsEnvelope } from "./document.ts";
import { parseSettingsLayers, type SettingsLayers } from "./layers.ts";
import { editSettingsSource, SettingsLayoutError } from "./source-edit.ts";

/** The file a save writes: the user's `alehouse.yaml` or the trusted workspace's. */
export type SettingsScope = "user" | "workspace";
/** One value to save at `path`. */
export type SettingsChange = { readonly path: readonly string[]; readonly value: unknown };

/** The values each product may save; `*` stands for any one name. A product
 * writes only its own values, so it never rewrites, or needs to understand,
 * another product's part of the file. */
const WRITABLE = {
  steward: [
    ["delegation", "mode"],
    ["delegation", "models", "defaultPreset"],
    ["delegation", "models", "presets", "*"],
  ],
} as const satisfies Record<string, readonly (readonly string[])[]>;
export type SettingsWriter = keyof typeof WRITABLE;

/** Why a save was refused, in words for the user. */
export class SettingsSaveError extends Error {}

const EMPTY: SettingsEnvelope = { version: 1 };

function mapping(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The value at `path` in one layer, or undefined when it is not set there. */
export function settingsLeaf(
  layer: SettingsEnvelope | undefined,
  path: readonly string[],
): unknown {
  let value: unknown = layer;
  for (const key of path) {
    const parent = mapping(value);
    if (!parent || !Object.hasOwn(parent, key)) return undefined;
    value = parent[key];
  }
  return value;
}

function owns(writer: SettingsWriter, path: readonly string[]): boolean {
  return WRITABLE[writer].some(
    (pattern) =>
      pattern.length === path.length &&
      pattern.every((segment, i) => segment === "*" || segment === path[i]),
  );
}

/** What the layer means after the changes, computed apart from the text edits. */
function patched(layer: SettingsEnvelope | undefined, changes: readonly SettingsChange[]) {
  const document = structuredClone(layer ?? EMPTY) as Record<string, unknown>;
  for (const { path, value } of changes) {
    let parent = document;
    for (const key of path.slice(0, -1)) {
      if (!Object.hasOwn(parent, key)) parent[key] = {};
      parent = mapping(parent[key])!;
    }
    parent[path[path.length - 1]!] = value;
  }
  return document;
}

const dotted = (path: readonly string[]) => path.join(".");

/** The new text of one settings file: `files[scope]` (or a new file) with
 * `changes` and nothing else changed. The caller checks that `files` are the
 * reviewed bytes before editing. Refuses values the writer does not own,
 * changes that cannot keep the file's layout and comments, and settings
 * `validate` rejects. */
export function editSettings(options: {
  writer: SettingsWriter;
  scope: SettingsScope;
  /** The admitted files as they are now. */
  files: { readonly user: string | undefined; readonly workspace: string | undefined };
  changes: readonly SettingsChange[];
  /** The writer's own check of the layers after saving; throw to refuse. */
  validate: (next: SettingsLayers, current: SettingsLayers) => void;
}): { text: string; layers: SettingsLayers } {
  const { writer, scope, files, changes, validate } = options;
  if (!changes.length) throw new SettingsSaveError("Nothing to save.");
  for (const { path } of changes)
    if (!owns(writer, path)) throw new SettingsSaveError(`${dotted(path)} is not ${writer}'s.`);
  let current: SettingsLayers;
  try {
    current = parseSettingsLayers(files);
  } catch (error) {
    throw new SettingsSaveError(`Fix the settings first: ${(error as Error).message}.`);
  }
  let text = files[scope] ?? "version: 1\n";
  for (const { path, value } of changes) {
    try {
      text = editSettingsSource(text, scope, path, value);
    } catch (error) {
      if (!(error instanceof SettingsLayoutError)) throw error;
      throw new SettingsSaveError(
        `Cannot save ${dotted(path)} without changing the file's layout or comments; edit the file instead.`,
      );
    }
  }
  const layer = parseSettingsEnvelope(text, scope);
  if (!isDeepStrictEqual(layer, patched(current[scope], changes)))
    throw new SettingsSaveError("The edit would change other settings; edit the file instead.");
  const next: SettingsLayers = { ...current, [scope]: layer };
  try {
    validate(next, current);
  } catch (error) {
    throw new SettingsSaveError(
      `The saved settings would be invalid: ${(error as Error).message}.`,
    );
  }
  return { text, layers: next };
}
