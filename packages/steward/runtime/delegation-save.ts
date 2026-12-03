import { homedir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import type { readSettingsFiles } from "../../../src/shared/settings-files.mjs";
import {
  settingsTarget,
  writeSettingsFile,
  type ReviewedSettingsTarget,
} from "../../../src/shared/settings-write.mjs";
import { parseSettingsLayers, type SettingsLayers } from "../../../src/settings/layers.ts";
import {
  editSettings,
  settingsLeaf,
  type SettingsChange,
  type SettingsScope,
} from "../../../src/settings/save.ts";
import {
  DELEGATION_SLOTS,
  resolveDelegationSettings,
  type DelegationModels,
} from "../settings/delegation.ts";
import { delegationFromLayers } from "./delegation-settings.ts";
import { packagedModes } from "./packaged-modes.ts";
import type { SessionRouting, SettledChoices } from "./session-routing.ts";

type Location = Parameters<typeof readSettingsFiles>[0];
type Preset = DelegationModels["presets"][string];

/** One value a save changes, as the panel lists it. */
export type SaveLine = { readonly label: string; readonly from: string; readonly to: string };

/** What a save changes, worked out from the session's choices and the files. */
interface SavePlan {
  readonly lines: readonly SaveLine[];
  /** Saved values a trusted workspace file sets for this project, so a fresh
   * session here still starts from the workspace's. */
  readonly overridden: readonly string[];
  readonly changes: readonly SettingsChange[];
  /** The saved choices that the file decides here once saved. */
  readonly settled: SettledChoices;
}

/** A save the user reviews before it is written: this session's choices that
 * differ from what `scope`'s file gives a fresh session. */
export interface DelegationSave extends SavePlan {
  readonly scope: SettingsScope;
  /** The destination as the user reads it, `~/…` under the home directory,
   * with the resolved path when the user settings directory is linked. */
  readonly path: string;
  /** The destination and exact settings texts as reviewed. */
  readonly destination: ReviewedSettingsTarget;
  /** The parsed layers as reviewed. */
  readonly baseline: SettingsLayers;
}

const MODE = ["delegation", "mode"] as const;
const DEFAULT_PRESET = ["delegation", "models", "defaultPreset"] as const;
const presetPath = (name: string) => ["delegation", "models", "presets", name] as const;
/** Strongest first, as the panel lists them. */
const SLOTS = [...DELEGATION_SLOTS].reverse();

/** A path as the user would type it, `~/…` under the home directory, with any
 * control or format character escaped so that it shows as it is. */
function shown(path: string): string {
  const home = homedir();
  const short = home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
  return short.replace(
    /[\p{Cc}\p{Cf}\\]/gu,
    (character) => `\\u{${character.codePointAt(0)!.toString(16)}}`,
  );
}

/** The session's definition, written as the file has it: an effort the file
 * leaves out stays out while it is `inherit`. */
function definition(next: Preset, old: Preset | undefined): Preset {
  const slots = {} as Preset["slots"];
  for (const slot of DELEGATION_SLOTS) {
    const { model, effort = "inherit" } = next.slots[slot];
    const explicit = old !== undefined && Object.hasOwn(old.slots[slot], "effort");
    slots[slot] = effort === "inherit" && !explicit ? { model } : { model, effort };
  }
  return { version: next.version, slots };
}

/** What writing `next` as `name` changes, against `old`, what a fresh session
 * has now from this file or one below it. Each value that differs; every
 * value written when the file lacks the preset and gets it whole (`whole`). */
function presetLines(
  name: string,
  next: Preset,
  old: Preset | undefined,
  whole: boolean,
): SaveLine[] {
  const lines: SaveLine[] = [];
  const none = "none";
  if (whole)
    lines.push(
      old
        ? { label: name, from: "only in user settings", to: "copied whole to this file" }
        : { label: name, from: "not in this file", to: "added" },
    );
  if (whole || old?.version !== next.version)
    lines.push({ label: `${name} version`, from: old?.version ?? none, to: next.version });
  for (const slot of SLOTS) {
    const before = old?.slots[slot];
    const after = next.slots[slot];
    if (whole || before?.model !== after.model)
      lines.push({ label: `${name} ${slot}`, from: before?.model ?? none, to: after.model });
    const from = before ? (before.effort ?? "inherit") : none;
    const to = after.effort ?? "inherit";
    const written = after.effort !== undefined;
    if (from !== to ? before !== undefined || written : whole && written)
      lines.push({ label: `${name} ${slot} effort`, from, to });
  }
  return lines;
}

/** What saving this session's mode, default preset and changed presets to
 * `scope`'s file, among `layers`, would change. */
function plan(routing: SessionRouting, layers: SettingsLayers, scope: SettingsScope): SavePlan {
  // What a fresh session gets from this file and those below it.
  const view: SettingsLayers = scope === "user" ? { user: layers.user } : layers;
  const before = resolveDelegationSettings(view, packagedModes());
  const changes: SettingsChange[] = [];
  const lines: SaveLine[] = [];
  const overridden: string[] = [];
  const settled = { mode: false, defaultPreset: false, presets: [] as string[] };
  /** Add one change. Returns whether the saved value decides here: a user
   * value the workspace also sets does not. */
  const add = (path: readonly string[], value: unknown, label: string, more: SaveLine[]) => {
    changes.push({ path, value });
    lines.push(...more);
    const decides = scope !== "user" || settingsLeaf(layers.workspace, path) === undefined;
    if (!decides) overridden.push(label);
    return decides;
  };
  if (routing.mode !== before.mode)
    settled.mode = add(MODE, routing.mode, "mode", [
      { label: "mode", from: before.mode, to: routing.mode },
    ]);
  const preset = routing.preset;
  if (preset !== undefined && preset !== before.models.defaultPreset)
    settled.defaultPreset = add(DEFAULT_PRESET, preset, "default preset", [
      { label: "default preset", from: before.models.defaultPreset ?? "none", to: preset },
    ]);
  const session = routing.models();
  for (const name of routing.presets) {
    if (!routing.edited(name)) continue;
    const old = Object.hasOwn(before.models.presets, name)
      ? before.models.presets[name]
      : undefined;
    const next = definition(session.presets[name]!, old);
    const whole = settingsLeaf(layers[scope], presetPath(name)) === undefined;
    const more = presetLines(name, next, old, whole);
    if (more.length && add(presetPath(name), next, name, more)) settled.presets.push(name);
  }
  return { lines, overridden, changes, settled };
}

/** The parts of a plan the user reviews. */
const reviewed = ({ lines, overridden, changes, settled }: SavePlan): SavePlan => ({
  lines,
  overridden,
  changes,
  settled,
});

/** What saving this session's mode, default preset and changed presets to
 * `scope`'s file would change. Delegation On or Off is not saved. Throws an
 * error that says why when the files cannot be read or are invalid. */
export function planDelegationSave(
  routing: SessionRouting,
  location: Location,
  scope: SettingsScope,
): DelegationSave {
  if (scope === "workspace" && !location.projectTrusted)
    throw new Error("Saving to this project needs Pi to trust it.");
  const destination = settingsTarget(location, scope);
  const { path, target, files } = destination;
  const layers = parseSettingsLayers(files);
  return {
    ...plan(routing, layers, scope),
    scope,
    path: target === path ? shown(path) : `${shown(path)} (at ${shown(target)})`,
    destination,
    baseline: layers,
  };
}

/** Write a reviewed save to the file it was reviewed for, then take the values
 * that file now decides here as this session's settings, so the panel no
 * longer marks them changed; no route changes. Refuses changed choices,
 * a different destination, or changed settings text since review. Throws
 * an error that says why; returns the file saved, `~/…` under the home
 * directory. */
export function saveDelegation(
  save: DelegationSave,
  routing: SessionRouting,
  location: Location,
): string {
  const { scope } = save;
  if (!isDeepStrictEqual(reviewed(plan(routing, save.baseline, scope)), reviewed(save)))
    throw new Error("The choices changed since you reviewed this save; review it again.");
  const { path } = writeSettingsFile(
    location,
    scope,
    (files) =>
      editSettings({
        writer: "steward",
        scope,
        files,
        changes: save.changes,
        validate(next, current) {
          delegationFromLayers(next);
          // A user file must still work where no workspace file sets anything,
          // unless it did not before this save either.
          if (scope !== "user" || !next.workspace) return;
          try {
            delegationFromLayers({ user: current.user });
          } catch {
            return;
          }
          delegationFromLayers({ user: next.user });
        },
      }).text,
    save.destination,
  );
  routing.adoptSaved(save.settled);
  return shown(path);
}
