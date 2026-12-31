import assert from "node:assert/strict";

// Steward's entries share the preset router and the alehouse.yaml readers.
// Only the plugin ships supervision and the Delegation panel's reviewed saves.
// Hearth supplies the Pi subagent runtime and Joinery the panel
// controls, each through its public package entries.
const steward = "lib/packages/steward";
const autoloadEntry = `${steward}/index`;
const hostEntry = `${steward}/host`;
const supervision = `${steward}/supervision`;
const ui = (name) => `${steward}/ui/${name}`;
const runtime = (name) => `${steward}/runtime/${name}`;
const settings = (name) => `${steward}/settings/${name}`;
const presentation = (name) => `${steward}/presentation/${name}`;
const shared = (name) => `lib/src/shared/${name}`;
const router = `${steward}/router`;
const difficulty = `${steward}/difficulty`;
const resolveRoute = runtime("resolve-route");
const delegationSettings = runtime("delegation-settings");
const delegationSave = runtime("delegation-save");
const packagedModes = runtime("packaged-modes");
const commandEntry = "lib/src/commands/entry";
const settingsModule = (name) => `lib/src/settings/${name}`;
const settingsFiles = shared("settings-files");
const settingsWrite = shared("settings-write");
const moduleStem = (path) => path.replace(/\.(d\.mts|mjs|d\.ts|ts|js)$/, "");
const entrypoint = (stem) => Object.freeze({ types: `./${stem}.d.ts`, import: `./${stem}.js` });
const pairs = (stems) => stems.flatMap((stem) => [`${stem}.js`, `${stem}.d.ts`]);

const helpers = (stems) => stems.flatMap((stem) => [`${stem}.mjs`, `${stem}.d.mts`]);
export const stewardEntrypoints = Object.freeze({
  ".": entrypoint(autoloadEntry),
  "./host": entrypoint(hostEntry),
});
const sharedClosure = Object.freeze([
  ...pairs([
    router,
    difficulty,
    resolveRoute,
    delegationSettings,
    packagedModes,
    settings("delegation"),
    settings("roles"),
    ...["document", "fields", "layers", "ui"].map(settingsModule),
  ]),
  ...helpers([settingsFiles]),
]);
// The Subagents widget, Agents panel and Delegation panel, with the child
// observers and parent actions they use. Only the plugin entry loads them.
const supervisionClosure = Object.freeze([
  ...pairs([
    supervision,
    ...[
      "agent-detail",
      "agent-detail-actions-menu",
      "agent-detail-controls",
      "agent-detail-fields",
      "agent-detail-layout",
      "agent-detail-transcript-cache",
      "agents-panel",
      "agents-panel-layout",
      "communication-bubble",
      "delegation-layout",
      "delegation-panel",
      "delegation-save-review",
      "format",
      "panel-coordinator",
      "permission-dialog-yield",
      "run-fields",
      "run-presentation",
      "run-result",
      "runs",
      "runs-layout",
      "styled-row",
      "subagents-widget",
      "text",
      "tool-result-projection",
      "transcript",
      "transcript-tool-card",
      "widget-cost",
      "widget-render",
      "widget-row",
    ].map(ui),
    ...[
      "activity-observer",
      "activity-types",
      "line-preview",
      "run-badges",
      "session-handoff",
      "session-preset",
      "session-report",
      "session-routing",
      "settings-report",
      "source-stats",
      "user-stop",
    ].map(runtime),
    ...["display-data", "observe-display", "plain-text", "tool-argument-text", "tool-identity"].map(
      presentation,
    ),
  ]),
  ...helpers(
    ["overlay-protocol", "stats-protocol", "ui-prompt-observer", "usage-figures"].map(shared),
  ),
]);
export const stewardModules = Object.freeze({
  ".": Object.freeze([
    ...pairs([
      autoloadEntry,
      commandEntry,
      ...["report", "save", "source-edit"].map(settingsModule),
      delegationSave,
    ]),
    ...helpers([settingsWrite]),
    ...sharedClosure,
    ...supervisionClosure,
  ]),
  "./host": Object.freeze([...pairs([hostEntry]), ...sharedClosure]),
});

// Every reviewed local edge between staged Steward modules. The two entries
// never import each other, and shared readers and inspections never reach a writer.
const localEdges = new Map([
  [
    autoloadEntry,
    [
      delegationSettings,
      supervision,
      presentation("observe-display"),
      commandEntry,
      router,
      runtime("session-handoff"),
      runtime("session-preset"),
      runtime("session-report"),
      runtime("session-routing"),
      runtime("settings-report"),
      ui("delegation-layout"),
    ],
  ],
  [hostEntry, [delegationSettings, router, settings("delegation")]],
  [router, [difficulty, resolveRoute, settings("delegation")]],
  [resolveRoute, [difficulty, settings("delegation")]],
  [
    delegationSettings,
    [
      packagedModes,
      settings("delegation"),
      settings("roles"),
      settingsModule("layers"),
      settingsModule("ui"),
      settingsFiles,
    ],
  ],
  [packagedModes, [settings("delegation"), settingsModule("document")]],
  [settings("delegation"), [settingsModule("fields")]],
  [settings("roles"), [settings("delegation"), settingsModule("fields")]],
  [settingsModule("document"), [settingsModule("fields")]],
  [settingsModule("layers"), [settingsModule("document")]],
  [settingsModule("report"), [settingsModule("layers"), settingsModule("ui")]],
  [settingsModule("ui"), [settingsModule("fields")]],
  [settingsModule("save"), ["document", "layers", "source-edit"].map(settingsModule)],
  [settingsModule("source-edit"), [settingsModule("document")]],
  [settingsWrite, [settingsFiles]],
  [
    delegationSave,
    [
      delegationSettings,
      packagedModes,
      settings("delegation"),
      settingsModule("layers"),
      settingsModule("save"),
      settingsWrite,
    ],
  ],
  [
    runtime("settings-report"),
    [
      delegationSettings,
      packagedModes,
      settings("delegation"),
      settings("roles"),
      settingsModule("layers"),
      settingsModule("report"),
      settingsModule("ui"),
      settingsFiles,
    ],
  ],
  [
    supervision,
    [
      runtime("activity-observer"),
      delegationSave,
      delegationSettings,
      presentation("observe-display"),
      runtime("session-routing"),
      runtime("source-stats"),
      runtime("user-stop"),
      ui("agent-detail-fields"),
      ui("delegation-panel"),
      ui("subagents-widget"),
      ui("panel-coordinator"),
      shared("overlay-protocol"),
    ],
  ],
  [runtime("session-report"), [resolveRoute, settings("delegation"), settingsModule("report")]],
  [runtime("session-routing"), [resolveRoute, settings("delegation")]],
  [runtime("session-handoff"), [runtime("session-routing")]],
  [ui("delegation-panel"), [settings("delegation"), ui("delegation-layout")]],
  [ui("delegation-layout"), [settings("delegation")]],
  [
    runtime("activity-observer"),
    [
      presentation("observe-display"),
      presentation("plain-text"),
      presentation("tool-identity"),
      runtime("activity-types"),
      runtime("line-preview"),
      runtime("run-badges"),
    ],
  ],
  [runtime("line-preview"), [presentation("plain-text")]],
  [runtime("run-badges"), [presentation("observe-display"), presentation("plain-text")]],
  [runtime("source-stats"), [presentation("observe-display"), shared("stats-protocol")]],
  [presentation("plain-text"), [presentation("tool-argument-text")]],
  [presentation("tool-identity"), [presentation("plain-text"), presentation("tool-argument-text")]],
  [
    ui("agents-panel"),
    [ui("agent-detail"), ui("agents-panel-layout"), ui("run-presentation"), ui("runs")],
  ],
  [
    ui("agent-detail"),
    [
      ui("agent-detail-actions-menu"),
      ui("agent-detail-controls"),
      ui("agent-detail-fields"),
      ui("agent-detail-layout"),
      ui("agents-panel-layout"),
      ui("run-presentation"),
      ui("text"),
    ],
  ],
  [ui("agent-detail-layout"), [ui("agent-detail-fields"), ui("agents-panel-layout")]],
  [
    ui("agent-detail-controls"),
    [ui("agent-detail-fields"), ui("format"), ui("run-presentation"), ui("text")],
  ],
  [
    ui("agent-detail-fields"),
    [
      presentation("tool-argument-text"),
      ui("format"),
      ui("run-fields"),
      ui("run-presentation"),
      ui("text"),
    ],
  ],
  [
    ui("run-fields"),
    [
      difficulty,
      ui("format"),
      ui("run-presentation"),
      ui("text"),
      ui("widget-cost"),
      shared("usage-figures"),
    ],
  ],
  [
    ui("subagents-widget"),
    [
      presentation("observe-display"),
      runtime("activity-observer"),
      runtime("activity-types"),
      ui("format"),
      ui("run-presentation"),
      ui("widget-render"),
    ],
  ],
  [ui("communication-bubble"), [ui("text")]],
  [
    ui("format"),
    [
      presentation("tool-argument-text"),
      runtime("activity-types"),
      ui("styled-row"),
      ui("text"),
      settingsModule("ui"),
      shared("usage-figures"),
    ],
  ],
  [
    ui("panel-coordinator"),
    [
      presentation("observe-display"),
      shared("overlay-protocol"),
      shared("ui-prompt-observer"),
      ui("agent-detail-transcript-cache"),
      ui("agents-panel"),
      ui("delegation-layout"),
      ui("delegation-panel"),
      ui("delegation-save-review"),
      ui("subagents-widget"),
      ui("permission-dialog-yield"),
      ui("transcript"),
    ],
  ],
  [ui("permission-dialog-yield"), [shared("ui-prompt-observer")]],
  [ui("run-presentation"), [difficulty, ui("format"), ui("text")]],
  [ui("run-result"), [ui("run-presentation"), ui("text")]],
  [
    ui("runs"),
    [ui("run-fields"), ui("run-presentation"), ui("run-result"), ui("runs-layout"), ui("text")],
  ],
  [ui("runs-layout"), [ui("run-presentation"), ui("text")]],
  [ui("styled-row"), [presentation("plain-text")]],
  [ui("text"), [presentation("plain-text")]],
  [ui("tool-result-projection"), [presentation("display-data")]],
  [
    ui("transcript"),
    [
      presentation("display-data"),
      presentation("tool-argument-text"),
      ui("communication-bubble"),
      ui("format"),
      ui("text"),
      ui("tool-result-projection"),
      ui("transcript-tool-card"),
    ],
  ],
  [ui("transcript-tool-card"), [presentation("display-data"), ui("tool-result-projection")]],
  [
    ui("widget-render"),
    [ui("subagents-widget"), ui("format"), ui("run-presentation"), ui("text"), ui("widget-row")],
  ],
  [
    ui("widget-row"),
    [ui("subagents-widget"), ui("format"), ui("run-presentation"), ui("text"), ui("widget-cost")],
  ],
]);
// Edges allowed only in type positions.
const typeOnlyEdges = new Map([
  [settings("delegation"), [settingsModule("document"), settingsModule("layers")]],
  [settings("roles"), [settingsModule("layers")]],
  [settingsModule("fields"), [settingsModule("document")]],
  [settingsModule("ui"), [settingsModule("document"), settingsModule("layers")]],
  [delegationSave, [runtime("session-routing"), settingsFiles]],
  [runtime("session-preset"), [runtime("session-routing")]],
  [runtime("session-report"), [runtime("session-routing")]],
  [supervision, [ui("delegation-layout")]],
  [ui("agents-panel"), [ui("runs-layout")]],
  [ui("agents-panel-layout"), [ui("format")]],
  [ui("agent-detail"), [ui("format")]],
  [ui("agent-detail-fields"), [ui("subagents-widget")]],
  [
    ui("agent-detail-layout"),
    [ui("agent-detail-actions-menu"), ui("agent-detail-controls"), ui("format")],
  ],
  [ui("agent-detail-actions-menu"), [ui("format")]],
  [ui("delegation-panel"), [runtime("session-routing")]],
  [ui("delegation-layout"), [runtime("session-routing")]],
  [ui("delegation-save-review"), [delegationSave]],
  [ui("panel-coordinator"), [delegationSave, ui("agent-detail"), ui("runs")]],
  [ui("subagents-widget"), [ui("run-fields")]],
  [ui("runs"), [ui("agents-panel-layout"), ui("format")]],
  [ui("runs-layout"), [ui("format")]],
]);

export function allowsStewardLocalEdge(importer, imported, { typeOnly }) {
  const from = moduleStem(importer);
  const to = moduleStem(imported);
  if (localEdges.get(from)?.includes(to)) return true;
  return typeOnly && (typeOnlyEdges.get(from)?.includes(to) ?? false);
}

const ai = "@earendil-works/pi-ai";
const sdk = "@earendil-works/pi-coding-agent";
const tui = "@earendil-works/pi-tui";
const hearth = "@pi-alehouse/hearth";
const hearthCore = `${hearth}/core`;
const joinery = "@pi-alehouse/joinery";
const joineryControls = "@pi-alehouse/joinery/controls";
const joineryFormat = "@pi-alehouse/joinery/format";
const typebox = "typebox";
const path = "node:path";
const util = "node:util";

// Relative sibling sources are compiled against these public Hearth and
// Joinery entries; no source file from either is copied into the Steward stage.
export const stewardSiblingSourceEntries = Object.freeze({
  "packages/hearth/index.ts": hearth,
  "packages/hearth/core/index.ts": hearthCore,
  "packages/joinery/index.ts": joinery,
  "packages/joinery/controls.ts": joineryControls,
  "packages/joinery/format.ts": joineryFormat,
});

// Review the exact bare specifiers for each module pair, including imports
// used only in declarations. A host peer is not an import permission by itself.
const externals = new Map([
  [autoloadEntry, [sdk, hearth]],
  [hostEntry, [sdk, hearth, typebox]],
  [delegationSettings, [sdk, path, hearth]],
  [packagedModes, ["node:fs"]],
  [settings("roles"), [hearth]],
  [router, [ai, typebox, hearth]],
  [resolveRoute, [hearth]],
  [commandEntry, [sdk]],
  [settingsModule("document"), ["yaml"]],
  [settingsModule("save"), [util]],
  [settingsModule("source-edit"), [util, "yaml"]],
  [settingsFiles, ["node:fs", path]],
  [settingsWrite, ["node:fs", path]],
  [delegationSave, ["node:os", util]],
  [runtime("session-handoff"), [sdk]],
  [runtime("session-preset"), [sdk]],
  [runtime("session-report"), [ai, sdk, hearth]],
  [supervision, [ai, sdk, hearth, hearthCore, joineryControls]],
  [runtime("activity-observer"), [sdk, hearthCore]],
  [runtime("line-preview"), [ai]],
  [runtime("run-badges"), [sdk, tui, util]],
  [runtime("settings-report"), [sdk, path]],
  [runtime("source-stats"), [sdk]],
  [runtime("user-stop"), [sdk, hearth]],
  [presentation("observe-display"), ["node:util/types"]],
  [ui("agent-detail"), [tui, hearth, hearthCore, joineryControls]],
  [ui("agent-detail-controls"), [tui, hearth, hearthCore, joineryControls]],
  [ui("agent-detail-fields"), [tui, joineryControls]],
  [ui("agent-detail-layout"), [tui]],
  [ui("agents-panel"), [tui, joineryControls]],
  [ui("agents-panel-layout"), [tui, joineryControls]],
  [ui("delegation-layout"), [tui, joinery, joineryFormat]],
  [ui("subagents-widget"), [sdk, tui, hearth, hearthCore]],
  [ui("communication-bubble"), [sdk, tui]],
  [ui("agent-detail-actions-menu"), [tui, joineryControls]],
  [ui("agent-detail-transcript-cache"), [sdk]],
  [ui("format"), [tui, hearthCore, joineryFormat]],
  [ui("panel-coordinator"), [sdk, tui, hearth, joinery, joineryControls]],
  [ui("delegation-panel"), [tui, joinery, joineryControls]],
  [ui("delegation-save-review"), [tui, joineryControls]],
  [ui("run-fields"), [tui, hearth, hearthCore, joineryControls, joineryFormat]],
  [ui("run-presentation"), [hearthCore, joineryFormat]],
  [ui("run-result"), [hearth]],
  [ui("runs"), [tui, hearth, hearthCore, joineryControls]],
  [ui("runs-layout"), [tui, hearthCore, joineryControls, joineryFormat]],
  [ui("text"), [tui]],
  [ui("tool-result-projection"), [sdk]],
  [ui("transcript"), [sdk, tui, hearth, hearthCore]],
  [ui("transcript-tool-card"), [sdk, tui]],
  [ui("widget-cost"), [hearthCore, joineryFormat]],
  [ui("widget-render"), [tui, hearthCore, joineryControls]],
  [ui("widget-row"), [tui]],
  [shared("ui-prompt-observer"), [util]],
]);
export function allowsStewardExternal(importer, specifier) {
  return externals.get(moduleStem(importer))?.includes(specifier) ?? false;
}
/** Keep the same module-relative locations in source, dist and the installed package. */
export const stewardData = Object.freeze(
  [
    "packages/steward/defaults.yaml",
    "docs/reference/settings/delegation.md",
    "docs/reference/settings/alehouse.schema.json",
  ].map((file) => [file, `lib/${file}`]),
);
export const stewardFiles = Object.freeze(
  [
    "LICENSE",
    "README.md",
    "THIRD_PARTY_NOTICES.md",
    "package.json",
    ...new Set(Object.values(stewardModules).flat()),
    ...stewardData.map(([, member]) => member),
  ].sort(),
);

// The contract is strict member equality for trusted, reviewed npm archives,
// not a safe extraction algorithm for arbitrary tar input. Compare an array,
// not a set, so even repeated allowlisted members fail.
export function assertStewardTarball(listing) {
  assert.deepEqual(
    listing.replace(/\n$/, "").split("\n").sort(),
    stewardFiles.map((member) => `package/${member}`),
    "Steward tarball must contain exactly the plugin and host closures",
  );
}

export function assertStewardEntrypoints(manifest) {
  assert.equal(manifest.type, "module");
  assert.deepEqual(manifest.exports, stewardEntrypoints);
  assert.deepEqual(manifest.pi, { extensions: [stewardEntrypoints["."].import] });
  assert.equal(manifest.bin, undefined, "Steward ships no launcher");
  assert.equal(manifest.directories?.bin, undefined, "Steward ships no bin directory");
}
