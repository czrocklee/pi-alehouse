import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences, truncateToWidth } from "@earendil-works/pi-tui";
import { createJiti } from "jiti";
import { resolveDelegationSettings } from "../../../packages/steward/settings/delegation.ts";
import { packagedModes } from "../../../packages/steward/runtime/packaged-modes.ts";
import { parseSettingsLayers } from "../../../src/settings/layers.ts";

const load = createJiti(import.meta.url, { fsCache: false }).import;
const { SessionRouting } = await load("../../../packages/steward/runtime/session-routing.ts");
const { bindSessionPreset } = await load("../../../packages/steward/runtime/session-preset.ts");
const { createStewardRouter } = await load("../../../packages/steward/router.ts");
const { DelegationPanel } = await load("../../../packages/steward/ui/delegation-panel.ts");

const slots = (provider, effort) =>
  [1, 2, 3, 4, 5]
    .map(
      (n) => `          d${n}: { model: ${provider}/d${n}${effort ? `, effort: ${effort}` : ""} }`,
    )
    .join("\n");
const settings = (extra = "") =>
  resolveDelegationSettings(
    parseSettingsLayers({
      user: `version: 1
delegation:
  enabled: true
  mode: lead
  models:
    defaultPreset: team
    presets:
      team:
        version: "1"
        slots:
${slots("local", "high").replace("local/d1, effort: high", "local/d1, effort: low")}
      wide:
        version: "1"
        slots:
${slots("cloud")}
${extra}`,
      workspace: undefined,
    }),
    packagedModes(),
  );

const fresh = (extra, roles = ["worker"]) => new SessionRouting(settings(extra), roles);

const models = [
  { ref: "local/d1", levels: ["off", "low", "high"] },
  { ref: "local/d5", levels: ["off", "low", "high"] },
  { ref: "cloud/d5", levels: ["off", "minimal", "max"] },
];
const unpaintedPanel = (routing, overrides = {}, requestSave) =>
  new DelegationPanel(
    {
      routing,
      models: () => models,
      parentThinking: () => "medium",
      unfinished: () => 0,
      ...overrides,
    },
    requestSave,
  );
const panelFor = (routing, overrides, requestSave) => {
  const panel = unpaintedPanel(routing, overrides, requestSave);
  panel.render(80, 40);
  return panel;
};
/** A row's text; a divider reads as a rule. */
const flat = (row) =>
  typeof row === "string"
    ? row
    : Array.isArray(row)
      ? row.map((span) => (typeof span === "string" ? span : span.text)).join("")
      : "─".repeat(8);
const text = (panel) => panel.render(80, 40).map(flat).join("\n");
/** The key hints as `key label`, before Joinery highlights a letter in place. */
const hintsOf = (panel) => {
  panel.render(80, 40);
  return panel
    .hints()
    .map(({ key, label, also }) => `${key}${also ? `/${also.key}` : ""} ${label}`)
    .join(" · ");
};
/** What a click on the painted hint for `key` does. */
const hint = (panel, key) => {
  const { length } = panel.render(80, 40);
  const found = panel.hints().find((each) => each.key === key);
  assert(found?.action, `${key} can be clicked`);
  return () => found.action(length);
};
/** The color of the first span on a row that contains `needle`. */
const colorOf = (panel, needle) => {
  for (const row of panel.render(80, 40)) {
    if (!Array.isArray(row)) continue;
    const span = row.find((part) => typeof part !== "string" && part.text.includes(needle));
    if (span) return span.color;
  }
  return undefined;
};

test("a session starts from its settings snapshot and saves nothing back", () => {
  const saved = settings();
  const before = structuredClone(saved);
  const routing = new SessionRouting(saved, ["worker"]);
  assert.equal(routing.mode, "lead");
  assert.equal(routing.preset, "team");
  assert.equal(routing.enabled, true);
  assert.deepEqual(routing.presets, ["team", "wide"]);
  assert.equal(routing.status(), "lead/team");
  assert.deepEqual(routing.slot("team", "d1"), {
    model: "local/d1",
    effort: "low",
    changed: { model: false, effort: false },
  });
  routing.usePreset("wide");
  routing.setModel("team", "d2", "cloud/other");
  routing.setEffort("team", "d3", "max");
  routing.setMode("supervisor");
  assert.deepEqual(saved, before, "the snapshot is never changed");
});

test("slot changes route new work and keep only what differs from the settings", () => {
  const routing = fresh();
  routing.setModel("team", "d2", "cloud/other");
  routing.setEffort("team", "d3", "max");
  assert.equal(routing.status(), "lead/team*");
  assert.equal(routing.edited("team"), true);
  assert.equal(routing.edited("wide"), false);
  const models = routing.models();
  assert.equal(models.presets.team.slots.d2.model, "cloud/other");
  assert.equal(models.presets.team.slots.d3.effort, "max");
  assert.equal(models.presets.team.slots.d1.effort, "low", "unchanged slots stay");
  assert.deepEqual(routing.slot("team", "d2").changed, { model: true, effort: false });

  // Choosing the settings' value again is no change.
  routing.setModel("team", "d2", "local/d2");
  routing.setEffort("team", "d3", "high");
  assert.equal(routing.edited("team"), false);
  assert.equal(routing.status(), "lead/team");

  routing.setEffort("team", "d4", "minimal");
  routing.resetSlot("team", "d4");
  assert.equal(routing.edited("team"), false);
  assert.throws(() => routing.setModel("nope", "d1", "a/b"), /Unknown preset/);
  assert.throws(() => routing.setModel("team", "d1", "no-provider"), /provider\/model/);
  assert.throws(() => routing.usePreset("nope"), /Unknown preset/);
});

test("Off withdraws admission with a new revision; only On restores it", () => {
  const routing = fresh();
  const seen = [];
  routing.subscribe(() => seen.push(routing.status()));
  routing.subscribe(() => {
    throw new Error("a failing listener cannot undo the choice");
  });
  assert.deepEqual(routing.admission(), { enabled: true, revision: 0 });
  routing.setEnabled(false);
  assert.deepEqual(routing.admission(), { enabled: false, revision: 1 });
  assert.equal(routing.status(), "off");
  routing.setEnabled(false);
  assert.equal(routing.admission().revision, 1, "repeating Off is no change");
  routing.usePreset("wide");
  assert.deepEqual(routing.admission(), { enabled: false, revision: 1 }, "a preset is not On");
  routing.setEnabled(true);
  assert.deepEqual(routing.admission(), { enabled: true, revision: 2 });
  routing.setMode("lead");
  assert.equal(routing.admission().revision, 2, "only Off and On change admission");
  assert.deepEqual(seen, ["off", "off", "lead/wide"]);
});

test("a session starts Off when its settings do", () => {
  const routing = new SessionRouting({ ...settings(), enabled: false }, ["worker"]);
  assert.equal(routing.enabled, false);
  assert.deepEqual(routing.admission(), { enabled: false, revision: 0 });
  assert.equal(routing.status(), "off");
  const panel = text(panelFor(routing));
  assert.match(
    panel,
    /^● Off ╌+ ○ Manual ─+ ○ Lead ─+ ○ Supervisor\n\n▎ The parent model gets no agent_\* tools/,
  );
  assert.match(hintsOf(panelFor(routing)), /E edit · O on$/);
  routing.setEnabled(true);
  assert.deepEqual(routing.admission(), { enabled: true, revision: 1 });
  assert.equal(routing.status(), "lead/team");
});

test("the guideline and status follow the mode", () => {
  const routing = fresh();
  const lead = routing.guideline();
  routing.setMode("manual");
  assert.equal(routing.status(), "manual/team");
  assert.notEqual(routing.guideline(), lead);
  routing.setMode("supervisor");
  assert.equal(routing.status(), "supervisor/team");
  assert.match(routing.guideline(), /^Supervise the work/);
});

test("the session and its panel use the settings' own modes, in settings order", () => {
  const routing = fresh(`  modes:
    solo: { guideline: Work alone. }
    lead: { guideline: Lead and delegate. }
    pair-review: { guideline: Pair with Agents and review their work. }`);
  assert.deepEqual(routing.modes, ["solo", "lead", "pair-review"]);
  assert.equal(routing.guideline(), "Lead and delegate.");
  const panel = panelFor(routing);
  assert.equal(colorOf(panel, "● Lead"), "accent");
  panel.handleInput("\x1b[C"); // right
  assert.equal(routing.mode, "pair-review");
  assert.match(
    text(panel),
    /^○ Off ╌+ ○ Solo ─+ ○ Lead ─+ ● Pair-review\n\n▎ Pair with Agents and review their work\.\n/,
  );
  assert.equal(routing.status(), "pair-review/team");
  assert.equal(routing.guideline(), "Pair with Agents and review their work.");
  panel.handleInput("\x1b[C"); // right stays on the last mode: Off is never a wrap away
  assert.equal(routing.mode, "pair-review");
  panel.handleInput("\x1b[D"); // left
  assert.equal(routing.mode, "lead");
  // Packaged modes are gone once the settings define their own.
  assert.throws(() => routing.setMode("supervisor"), /Unknown mode: supervisor/);
  assert.throws(() => routing.setMode("toString"), /Unknown mode: toString/);
  assert.equal(routing.mode, "lead");
});

test("a session whose every role has a role preset shows only the mode", () => {
  const routing = fresh("    rolePresets: { worker: wide }", ["worker"]);
  assert.equal(routing.followsDefault, false);
  assert.equal(routing.status(), "lead");
  const panel = panelFor(routing);
  assert.match(text(panel), /Each role uses its own role preset/);
  panel.handleInput("\r");
  assert.match(text(panel), /the default changes no route/);
  assert.equal(routing.preset, "team");
  // `*` marks a change only in a preset new Agents use.
  routing.setModel("team", "d1", "cloud/d1");
  assert.equal(routing.status(), "lead");
  routing.setModel("wide", "d1", "local/d1");
  assert.equal(routing.status(), "lead*");
  routing.offer(["worker", "helper"]);
  assert.equal(routing.followsDefault, true);
  assert.equal(routing.status(), "lead/team*", "the role preset's change still shows");
  routing.resetSlot("wide", "d1");
  assert.equal(routing.status(), "lead/team*", "and so does the default's");
});

test("choosing a preset reports what changed and never turns delegation on", () => {
  const own = fresh("    rolePresets: { worker: wide }", ["worker"]);
  assert.equal(own.usePreset("wide"), "unchanged");
  assert.equal(own.preset, "team", "an unchanged choice keeps the default");
  own.setEnabled(false);
  assert.equal(own.usePreset("wide"), "unchanged");
  assert.equal(own.enabled, false);

  const follows = fresh();
  assert.equal(follows.usePreset("wide"), "routed");
  follows.setEnabled(false);
  assert.equal(follows.usePreset("team"), "routed");
  assert.deepEqual([follows.enabled, follows.preset], [false, "team"]);
  const panel = panelFor(follows);
  panel.handleInput("\x1b[B");
  panel.handleInput("\r");
  assert.match(
    text(panel),
    /New Agents in roles without a role preset use wide once delegation is on\./,
  );
  assert.deepEqual([follows.enabled, follows.preset], [false, "wide"]);
});

const sessionId = "current";
const entry = (data) => ({
  type: "custom",
  customType: "pi-alehouse:steward:session-preset:v1",
  data,
});

function history(t, routing, branch, failWrite = false) {
  const warnings = [];
  const getBranch = t.mock.fn(branch);
  const appendEntry = t.mock.fn(() => {
    if (failWrite) throw new Error("private write error");
  });
  const binding = bindSessionPreset(
    { appendEntry },
    { sessionManager: { getBranch } },
    sessionId,
    routing,
    false,
    (message) => warnings.push(message),
  );
  return { binding, getBranch, appendEntry, warnings };
}

test("only an entry with its own matching session ID can mask a branch preset", (t) => {
  const routing = fresh();
  const branch = [
    entry({ sessionId, preset: "wide" }),
    entry({ sessionId: "copied", preset: null }),
    entry(Object.create({ sessionId })),
    entry(null),
    entry("team"),
  ];
  const { binding, appendEntry, warnings } = history(t, routing, () => branch);
  assert.equal(routing.preset, "wide");
  for (const data of [
    { sessionId },
    { sessionId, preset: 1 },
    Object.assign(Object.create({ preset: "wide" }), { sessionId }),
  ]) {
    branch.push(entry(data));
    binding.restore();
    assert.equal(routing.preset, "team", "an invalid latest choice masks the older one");
    branch.pop();
    binding.restore();
    assert.equal(routing.preset, "wide");
  }
  assert.equal(appendEntry.mock.callCount(), 0);
  assert.deepEqual(warnings, []);
});

test("when all offered roles have presets the session neither reads nor records a default", (t) => {
  const routing = fresh("    rolePresets: { worker: team }", ["worker", "other"]);
  routing.offer(["worker"]);
  const { getBranch, appendEntry } = history(t, routing, () => [
    entry({ sessionId, preset: "wide" }),
  ]);
  routing.usePreset("wide");
  routing.setEnabled(false);
  assert.equal(routing.preset, "team");
  assert.equal(getBranch.mock.callCount(), 0);
  assert.equal(appendEntry.mock.callCount(), 0);
});

test("history failures warn without undoing a choice or retrying on unrelated edits", (t) => {
  const routing = fresh();
  const { appendEntry, warnings } = history(
    t,
    routing,
    () => {
      throw new Error("private read error");
    },
    true,
  );
  assert.equal(routing.preset, "team");
  routing.usePreset("wide");
  routing.setMode("manual");
  routing.setEffort("wide", "d1", "high");
  routing.setEnabled(false);
  assert.equal(routing.preset, "wide");
  assert.equal(appendEntry.mock.callCount(), 1);
  assert.deepEqual(warnings, [
    "Could not read this session's delegation preset.",
    "Could not record the delegation preset. It may not be restored on resume.",
  ]);
});

test("the live router routes each spawn through the session's current choice", () => {
  const saved = settings();
  const routing = new SessionRouting(saved, ["worker"]);
  const router = createStewardRouter(saved, routing);
  const catalogue = ["local", "cloud"].flatMap((provider) =>
    [1, 2, 3, 4, 5].map((n) => ({ provider, id: `d${n}`, reasoning: true })),
  );
  const route = (difficulty) =>
    router.route({
      role: "worker",
      fields: { reasoning_difficulty: difficulty },
      parentThinking: "medium",
      parentModel: undefined,
      models: catalogue,
    });
  assert.deepEqual([route(3).provider, route(3).model, route(3).thinking], ["local", "d3", "high"]);
  routing.usePreset("wide");
  assert.deepEqual([route(3).provider, route(3).thinking], ["cloud", "medium"], "wide inherits");
  routing.setModel("wide", "d3", "local/d5");
  routing.setEffort("wide", "d3", "minimal");
  assert.deepEqual(
    [route(3).provider, route(3).model, route(3).thinking],
    ["local", "d5", "minimal"],
  );
  // Off is Hearth's admission, checked before it asks for a route.
  routing.setEnabled(false);
  assert.equal(route(3).model, "d5");
});

/** The body cell where `needle` starts in a paint of `width` columns. */
const cell = (panel, needle, width = 80) => {
  const rows = panel.render(width, 40).map(flat);
  const row = rows.findIndex((each) => each.includes(needle));
  assert(row >= 0, `${needle} is painted`);
  return { row, column: rows[row].indexOf(needle) };
};
const pointer = (panel, type, at, paintedBodyRows) =>
  panel.handlePointer(
    { type, button: "left", shift: false, alt: false, ctrl: false, ...at },
    paintedBodyRows,
  );
const click = (panel, at, paintedBodyRows) => {
  assert.equal(pointer(panel, "press", at, paintedBodyRows), true, "the press is claimed");
  pointer(panel, "release", at, paintedBodyRows);
  pointer(panel, "click", at, paintedBodyRows);
};
const DIVIDER = "─".repeat(8);
/** The guideline rows under the mode row, without padding. */
const guidelineRows = (rows) =>
  rows
    .slice(1, rows.indexOf(DIVIDER))
    .filter(Boolean)
    .map((row) => row.replace(/^▎ /, ""));

/** The stripe's text: the last note, or the guideline. */
const noteOf = (panel, width = 80) =>
  guidelineRows(panel.render(width, 40).map(flat)).join(" ").trim();

test("the panel shows sections for mode, presets and slots and changes them with keys", () => {
  const routing = fresh();
  const panel = panelFor(routing);
  const rows = panel.render(80, 40);
  const screen = rows.map(flat).join("\n");
  assert.match(screen, /^○ Off ╌+ ○ Manual ─+ ● Lead ─+ ○ Supervisor\n\n▎ Lead the work: /);
  assert.match(screen, /\nPresets +│ Slots · team +settings default\n/);
  assert.match(
    screen,
    /\n▸ team +● │ d5 {2}local\/d5 +high\n {2}wide +│ d4 {2}local\/d4 {2}unavailable +high\n/,
  );
  assert.equal(hintsOf(panel), "←→ mode · ↑↓ preset · E edit · O off", "team is already in use");
  assert.deepEqual(
    rows.filter((row) => !Array.isArray(row) && typeof row === "object").length,
    1,
    "one divider, between the mode and the split presets and slots",
  );
  assert.equal(colorOf(panel, "unavailable"), "warning");
  const [, , team] = rows.find((row) => flat(row).startsWith("▸ team"));
  assert.deepEqual(team, { text: "team", color: "accent", bold: true }, "selected");
  assert.equal(colorOf(panel, "settings default"), "muted");
  assert.equal(colorOf(panel, "● Lead"), "accent");
  assert.equal(colorOf(panel, "Lead the work"), "muted");

  panel.handleInput("\x1b[B"); // down
  assert.equal(hintsOf(panel), "←→ mode · ↑↓ preset · Enter use · E edit · O off");
  panel.handleInput("\r"); // enter
  assert.equal(routing.preset, "wide");
  assert.match(text(panel), /New Agents in roles without a role preset use wide/);
  assert.equal(colorOf(panel, "New Agents in roles without a role preset use wide"), "success");
  panel.handleInput("\x1b[C"); // right
  assert.equal(routing.mode, "supervisor");
  panel.handleInput("\x1b[D"); // left
  assert.equal(routing.mode, "lead");
});

test("the slider sits over the shown mode's guideline, which keeps its height", () => {
  const routing = fresh();
  const panel = panelFor(routing);
  const rows = () => panel.render(80, 40).map(flat);
  const height = rows().length;
  assert.equal(guidelineRows(rows()).join(" ").replace(/\s+/g, " ").trim(), routing.guideline());
  for (const row of rows().slice(1, rows().indexOf(DIVIDER)).filter(Boolean))
    assert(row.length <= 80 && row.startsWith("▎ "));
  panel.handleInput("\x1b[C"); // right
  assert.match(rows().join("\n"), /○ Lead ─+ ● Supervisor\n\n▎ Supervise the work: /);
  assert.equal(guidelineRows(rows()).join(" ").replace(/\s+/g, " ").trim(), routing.guideline());
  assert.equal(rows().length, height, "every mode's guideline gets the same rows");

  // Too narrow for the track: the mode steps in place.
  assert.equal(
    panel
      .render(30, 40)
      .map(flat)
      .find((row) => row.startsWith("Mode")),
    "Mode ‹ Supervisor ›",
  );
  // Short: the guideline keeps its beginning and ends in an ellipsis.
  const short = panel.render(80, 5).map(flat);
  assert.equal(short.length, 5);
  assert.match(short[1], /^▎ Supervise the work: /);
  assert.match(short[2], /^▎ \S.*…$/);
  assert(short[2].length <= 80);

  // Off fills its own stop, and what it does takes the guideline's rows.
  routing.setEnabled(false);
  assert.equal(colorOf(panel, "● Off"), "warning");
  assert.equal(colorOf(panel, "Supervisor"), "dim");
  assert.match(
    guidelineRows(rows()).join(" "),
    /^The parent model gets no agent_\* tools and no new work is admitted\./,
  );
  assert.equal(rows().length, height, "and keeps the height");
});

test("a guideline word wider than the panel wraps across rows", () => {
  const word = "x".repeat(48);
  const routing = fresh(`  modes:
    lead: { guideline: Read ${word} first. }`);
  const screen = panelFor(routing).render(30, 40).map(flat);
  const at = screen.findIndex((row) => row.startsWith("▎ Read"));
  assert(at > 0);
  assert.deepEqual(screen.slice(at, at + 3), [
    "▎ Read",
    `▎ ${"x".repeat(28)}`,
    `▎ ${"x".repeat(20)} first.`,
  ]);
});

test("a press on the slider drags a preview of the nearest stop and its release chooses it", () => {
  const routing = fresh();
  const panel = panelFor(routing);
  const supervisor = cell(panel, "○ Supervisor");
  assert.equal(pointer(panel, "press", supervisor), true);
  assert.equal(routing.mode, "lead", "a press only previews");
  assert.match(text(panel), /◉ Supervisor\n\n▎ Supervise the work: /);
  // The drag follows the pointer anywhere, choosing the nearest stop.
  pointer(panel, "drag", { row: supervisor.row + 6, column: 2 });
  assert.match(text(panel), /^◉ Off ╌+ ○ Manual/);
  assert.match(
    guidelineRows(text(panel).split("\n"))[0],
    /^The parent model gets no agent_\* tools/,
  );
  const below = { row: supervisor.row + 6, column: cell(panel, "○ Manual").column };
  pointer(panel, "drag", below);
  assert.match(text(panel), /◉ Manual ─+ ● Lead/);
  assert.match(guidelineRows(text(panel).split("\n"))[0], /^Start or assign Agent work/);
  pointer(panel, "release", below);
  pointer(panel, "click", below);
  assert.equal(routing.mode, "manual");
  assert.match(text(panel), /● Manual/);

  // A cancelled drag, or a key during one, chooses nothing.
  pointer(panel, "press", cell(panel, "○ Lead"));
  panel.handlePointer({ type: "cancel" });
  pointer(panel, "release", cell(panel, "○ Lead"));
  pointer(panel, "press", cell(panel, "○ Supervisor"));
  panel.handleInput("x");
  pointer(panel, "release", cell(panel, "○ Supervisor"));
  assert.equal(routing.mode, "manual");
  assert.doesNotMatch(text(panel), /◉/);

  // The narrow stepper's arrows step along the same stops, Off first.
  click(panel, cell(panel, "›", 30));
  assert.equal(routing.mode, "lead");
  click(panel, cell(panel, "‹", 30));
  click(panel, cell(panel, "‹", 30));
  assert.deepEqual([routing.enabled, routing.mode], [false, "manual"]);
  assert(panel.render(30, 40).map(flat).includes("Mode ‹ Off ›"));
  click(panel, cell(panel, "‹", 30));
  assert.equal(routing.enabled, false, "held at Off");
  click(panel, cell(panel, "›", 30));
  assert.deepEqual([routing.enabled, routing.mode], [true, "manual"]);
});

test("clipped mode and effort rows arm neither the ellipsis nor the corresponding keys", () => {
  const routing = fresh();
  routing.setMode("manual");
  const panel = panelFor(routing);
  const inert = (width, expected) => {
    const rows = panel
      .render(width, 40)
      .map(flat)
      .map((line) => stripTerminalSequences(truncateToWidth(line, width, "…")));
    const row = rows.indexOf(expected);
    assert(row >= 0, `${expected} is on screen`);
    const at = { row, column: width - 1 };
    assert.equal(pointer(panel, "press", at), false);
    pointer(panel, "release", at);
    pointer(panel, "click", at);
    panel.handleInput("\x1b[D", rows.length);
  };
  inert(6, "Mode …");
  panel.handleInput("o");
  assert.deepEqual([routing.enabled, routing.mode], [true, "manual"]);
  panel.handleInput("e");
  inert(7, "▸ d5  …");
  assert.equal(routing.slot("team", "d5").effort, "high");
  // Even with the arrow in view there is no editable slot if the model is hidden.
  assert.equal(pointer(panel, "press", cell(panel, "‹ high", 16)), false);
  panel.handleInput("\x1b[D");
  assert.equal(routing.slot("team", "d5").effort, "high");
  click(panel, cell(panel, "‹ high", 30));
  assert.equal(routing.slot("team", "d5").effort, "low");
});

test("edits need a paint, and old effort arrows cannot edit a different preset", () => {
  const routing = fresh();
  const panel = unpaintedPanel(routing);
  panel.handleInput("o");
  assert.equal(routing.enabled, true);
  panel.handleInput("e");
  const arrow = cell(panel, "‹ high");
  panel.handleInput("\t");
  panel.handleInput("\x1b[B"); // wide is highlighted but its slots have not been painted
  click(panel, arrow);
  assert.equal(routing.slot("wide", "d5").effort, "inherit");
  assert.equal(routing.slot("team", "d5").effort, "high");
  assert.match(text(panel), /Enlarge the terminal to change this\./);
});

test("keys and clicks use only the rows Joinery fitted, including on release", () => {
  const routing = fresh();
  const panel = panelFor(routing);
  const wide = cell(panel, "  wide");
  panel.handleInput("\x1b[B");
  panel.handleInput("\r", wide.row);
  assert.equal(pointer(panel, "press", wide, wide.row), false);
  assert.equal(pointer(panel, "press", wide, wide.row + 1), true);
  pointer(panel, "release", wide, wide.row);
  pointer(panel, "click", wide, wide.row + 1);
  assert.equal(routing.preset, "team", "a clipped release cannot revive on the next paint");
  click(panel, wide, wide.row + 1);
  assert.equal(routing.preset, "wide");

  const off = cell(panel, "○ Off");
  assert.equal(pointer(panel, "press", off), true);
  pointer(panel, "release", off, 0);
  assert.equal(routing.enabled, true);
  click(panel, off, 1);
  assert.equal(routing.enabled, false);
});

test("a held hint cannot reverse a newer delegation choice", () => {
  const routing = fresh();
  const panel = panelFor(routing);
  const off = hint(panel, "O");
  routing.setEnabled(false);
  off();
  assert.equal(routing.enabled, false, "the stale Off control cannot turn delegation on");
  hint(panel, "O")();
  assert.equal(routing.enabled, true);
});

test("an old Reset hint cannot reset a newly highlighted slot before or across repaint", () => {
  const routing = fresh();
  routing.setEffort("team", "d5", "low");
  routing.setEffort("team", "d1", "high");
  const efforts = () => [routing.slot("team", "d5").effort, routing.slot("team", "d1").effort];
  const panel = panelFor(routing);
  panel.handleInput("e");
  const reset = hint(panel, "R");
  panel.handleInput("1");
  reset();
  assert.deepEqual(efforts(), ["low", "high"]);

  panel.handleInput("5");
  const slot = cell(panel, "local/d5");
  for (let step = 0; step < 4; step++) pointer(panel, "wheel", { ...slot, wheelDelta: 1 });
  const freshReset = hint(panel, "R");
  reset();
  assert.deepEqual(efforts(), ["low", "high"]);
  freshReset();
  assert.deepEqual(efforts(), ["low", "low"]);
});

test("preset and model use hints follow the painted selection, not unpainted key movement", () => {
  const routing = fresh();
  const panel = panelFor(routing);
  const edit = hint(panel, "E");
  panel.handleInput("\x1b[B");
  const use = hint(panel, "Enter");
  panel.handleInput("\x1b[A");
  use();
  assert.equal(routing.preset, "team");
  panel.handleInput("\x1b[B");
  edit();
  panel.handleInput("\r"); // Keyboard use still acts on the visible row just selected.
  assert.equal(routing.preset, "wide");
  panel.handleInput("e");
  const pick = hint(panel, "M");
  panel.handleInput("1");
  pick();
  assert.match(text(panel), /▸ d1\s+cloud\/d1/);
  panel.handleInput("m");
  const choose = hint(panel, "Enter");
  panel.handleInput("\x1b[B");
  choose();
  assert.equal(routing.slot("wide", "d1").model, "cloud/d1");
  hint(panel, "Enter")();
  assert.equal(routing.slot("wide", "d1").model, "local/d5");
});

test("a model picker painted for one slot cannot change another", () => {
  const routing = fresh();
  const panel = panelFor(routing);
  panel.handleInput("e");
  panel.handleInput("m");
  const model = cell(panel, "cloud/d5");
  panel.handleInput("\t");
  panel.handleInput("1");
  click(panel, model);
  assert.equal(routing.edited("team"), false);
  assert.match(text(panel), /Enlarge the terminal to change this\./);
});

test("a narrow stepper keeps both arrows and the mode before the Mode prefix", () => {
  const routing = fresh();
  routing.setMode("manual");
  const panel = panelFor(routing);
  const stepper = cell(panel, "‹ Manual ›", 10);
  click(panel, stepper);
  assert.equal(routing.enabled, false);
  const rows = panel.render(10, 40).map(flat);
  assert(rows.includes("‹ Off ›"));
  panel.handleInput("\x1b[C", rows.length);
  assert.equal(routing.enabled, true);
  panel.render(9, 40);
  assert.equal(pointer(panel, "press", stepper), false, "the mode no longer fits");
  panel.handleInput("\x1b[D");
  assert.equal(routing.enabled, true);
});

test("a visible slot ID can take focus without exposing edits to a hidden model", () => {
  const routing = fresh();
  const panel = panelFor(routing);
  panel.handleInput("e");
  click(panel, cell(panel, "d4", 16));
  const rows = panel.render(16, 40).map(flat);
  assert(rows.some((row) => row.startsWith("▸ d4")));
  panel.handleInput("\x1b[D", rows.length);
  assert.equal(routing.slot("team", "d4").effort, "high");
  assert.equal(pointer(panel, "press", cell(panel, "‹ high", 16)), false);
  click(panel, cell(panel, "d3  local/d3"));
  assert.match(text(panel), /▸ d3 {2}local\/d3/);
});

test("model ellipses do not fall through to whole-row clicks", () => {
  const routing = fresh();
  const panel = panelFor(routing);
  panel.handleInput("e");
  panel.handleInput("m");
  panel.handleInput("cloud");
  const label = cell(panel, "▸ cl…", 5);
  assert.equal(pointer(panel, "press", { row: label.row, column: 4 }), false);
  const hidden = cell(panel, "▸ …", 3);
  assert.equal(pointer(panel, "press", hidden), false);
  panel.handleInput("\r");
  assert.equal(routing.slot("team", "d5").model, "local/d5");
  click(panel, cell(panel, "cloud/d5"));
  assert.equal(routing.slot("team", "d5").model, "cloud/d5");
});

test("identically clipped model labels do not give different choices the same pointer revision", () => {
  const routing = fresh();
  let ref = "local/aaaaaaaa-one";
  const panel = panelFor(routing, { models: () => [{ ref, levels: ["high"] }] });
  panel.handleInput("e");
  panel.handleInput("m");
  const rows = panel.render(12, 40).map(flat);
  const first = panel.pointerRevision(rows.length);
  const model = rows.indexOf("▸ local/aaa…");
  assert(model >= 0);
  const beforeModel = panel.pointerRevision(model);
  ref = "local/aaaaaaaa-two";
  assert.deepEqual(panel.render(12, 40).map(flat), rows);
  assert.notEqual(panel.pointerRevision(rows.length), first);
  assert.equal(panel.pointerRevision(model), beforeModel, "only the fitted prefix matters");
});

test("the same painted model cell selects a literal ellipsis but not a truncation marker", () => {
  const label = "▸ local/model…";
  for (const ref of ["local/model…", "local/model-extra"]) {
    const routing = fresh();
    const panel = panelFor(routing, { models: () => [{ ref, levels: ["high"] }] });
    panel.handleInput("e");
    panel.handleInput("m");
    const { row } = cell(panel, label, label.length);
    const last = { row, column: label.length - 1 };
    if (ref === "local/model…") click(panel, last);
    else {
      assert.equal(pointer(panel, "press", last), false);
      assert.equal(routing.slot("team", "d5").model, "local/d5");
      click(panel, { row, column: last.column - 1 });
    }
    assert.equal(routing.slot("team", "d5").model, ref);
  }
});

test("clicks toggle delegation, use a preset, edit slots and pick a model", () => {
  const routing = fresh();
  const panel = panelFor(routing);
  click(panel, cell(panel, "○ Off"));
  assert.equal(routing.enabled, false);
  hint(panel, "O")();
  assert.deepEqual([routing.enabled, routing.mode], [true, "lead"], "on again in its mode");

  click(panel, cell(panel, "  wide"));
  assert.equal(routing.preset, "wide");
  assert.match(text(panel), /New Agents in roles without a role preset use wide\./);

  // A slot row enters the slots; its arrows step the effort.
  click(panel, cell(panel, "d3  cloud/d3"));
  assert.match(text(panel), /▸ d3 {2}cloud\/d3 {2}unavailable +‹ inherit ›/);
  const d3 = cell(panel, "d3  cloud/d3");
  const arrow = panel.render(80, 40).map(flat)[d3.row].indexOf("‹ inherit ›") + "‹ inherit ".length;
  click(panel, { row: d3.row, column: arrow });
  assert.equal(routing.slot("wide", "d3").effort, "off");
  // The model opens the chooser for its slot; a model row uses it.
  click(panel, cell(panel, "cloud/d1"));
  assert.match(text(panel), /Model · wide d1 {3}filter: ▏/);
  click(panel, cell(panel, "local/d5"));
  assert.equal(routing.slot("wide", "d1").model, "local/d5");
  // A hint acts as its key.
  hint(panel, "Tab")();
  assert.match(text(panel), /▸ wide\* +● │/);
  assert.match(text(panel), /Slots · wide +changed/);

  // Blank rows, guideline rows and dividers are not claimed: they select text.
  const rows = panel.render(80, 40).map(flat);
  const guideline = rows.findIndex((each) => /^▎ Lead/.test(each));
  for (const row of [rows.indexOf(""), rows.indexOf(DIVIDER), guideline]) {
    assert(row >= 0, "the tested row was painted");
    assert.equal(pointer(panel, "press", { row, column: 10 }), false);
  }
});

test("lists take the shared moving keys, except while the filter takes text", () => {
  const routing = fresh();
  const panel = panelFor(routing);
  const press = (...keys) => keys.forEach((key) => panel.handleInput(key));
  const selected = () =>
    text(panel)
      .split("\n")
      .map((row) => /▸ (\S+)/.exec(row)?.[1])
      .find(Boolean);
  press("j");
  assert.equal(selected(), "wide");
  press("j", "k");
  assert.equal(selected(), "team");
  press("\x1b[F"); // End
  assert.equal(selected(), "wide");
  press("\x1b[H"); // Home
  assert.equal(selected(), "team");
  press("l");
  assert.equal(routing.mode, "supervisor");
  press("H");
  assert.equal(routing.mode, "lead");

  press("e", "J");
  assert.equal(selected(), "d4");
  press("\x1b[F");
  assert.equal(selected(), "d1");
  press("h");
  assert.notEqual(routing.slot("team", "d1").effort, "low");
  press("m");
  assert.equal(selected(), "local/d1");
  press("\x1b[6~"); // Page Down
  assert.equal(selected(), "cloud/d5");
  press("\x1b[5~"); // Page Up
  assert.equal(selected(), "local/d1");
  press("l", "j");
  assert.match(text(panel), /filter: lj▏ +0 of 3\n/);
});

test("only the list with the keyboard has a cursor and an accent heading", () => {
  const panel = panelFor(fresh());
  const looks = (keyboard) => {
    const rows = panel.render(80, 40, keyboard);
    const heading = rows.find((row) => /^Presets/.test(flat(row)));
    const color = (name) => heading.find((span) => span.text === name).color;
    const marks = rows.flat().filter((span) => span.text === "▸");
    return [color("Presets"), color("Slots"), marks.map((span) => span.color)];
  };
  assert.deepEqual(looks(true), ["accent", undefined, ["accent"]]);
  assert.deepEqual(looks(false), [undefined, undefined, ["dim"]]);
  panel.handleInput("e");
  assert.deepEqual(looks(true), [undefined, "accent", ["accent"]]);
  assert.deepEqual(looks(false), [undefined, undefined, ["dim"]]);
});

test("a long model list says which part shows", () => {
  const many = Array.from({ length: 40 }, (_, index) => ({ ref: `cloud/m${index}`, levels: [] }));
  const panel = panelFor(fresh(), { models: () => many });
  panel.handleInput("e");
  panel.handleInput("m");
  assert.match(text(panel), /filter: ▏ +1–5 of 40\n/);
  for (const rows of [4, 6, 8]) {
    const painted = panel.render(80, rows).map(flat).join("\n");
    const [, first, last] = /(\d+)–(\d+) of 40/.exec(painted);
    assert.equal(painted.match(/cloud\/m/g).length, last - first + 1, painted);
  }
  for (const key of "m1") panel.handleInput(key);
  assert.match(text(panel), /filter: m1▏ +1–5 of 11\n/);
  panel.handleInput("2");
  assert.match(text(panel), /filter: m12▏ +1 of 40\n/);
});

test("the wheel moves the list under the pointer", () => {
  const routing = fresh();
  const panel = panelFor(routing);
  const wheel = (at, wheelDelta) =>
    panel.handlePointer({
      type: "wheel",
      button: "none",
      shift: false,
      alt: false,
      ctrl: false,
      wheelDelta,
      ...at,
    });
  assert.equal(wheel(cell(panel, "▸ team"), 1), true);
  assert.match(text(panel), /Slots · wide/, "the highlight moved without choosing");
  assert.equal(routing.preset, "team");
  assert.equal(wheel(cell(panel, "d5  cloud/d5"), 1), true);
  assert.match(text(panel), /▸ d4 {2}cloud\/d4/);
  assert.equal(wheel(cell(panel, "Off"), 1), false, "nothing to scroll");
});

test("the picker resets a fixed effort unsupported by the new model to inherit", () => {
  const routing = fresh();
  const panel = panelFor(routing);
  panel.handleInput("e");
  assert.match(text(panel), /▸ d5 {2}local\/d5 +‹ high ›/);
  panel.handleInput("\x1b[C"); // right: after high comes inherit, the first option
  assert.equal(routing.slot("team", "d5").effort, "inherit");
  panel.handleInput("\x1b[C");
  assert.equal(routing.slot("team", "d5").effort, "off", "only levels local/d5 accepts");

  panel.handleInput("1");
  panel.handleInput("m");
  for (const key of "cloud") panel.handleInput(key);
  assert.match(text(panel), /Model · team d1 {3}filter: cloud/);
  panel.handleInput("\r");
  assert.equal(routing.slot("team", "d1").model, "cloud/d5");
  assert.equal(routing.slot("team", "d1").effort, "inherit", "low is not a cloud/d5 level");
  assert.match(text(panel), /does not accept low; d1 now inherits/);
  panel.handleInput("r");
  assert.deepEqual(routing.slot("team", "d1"), {
    model: "local/d1",
    effort: "low",
    changed: { model: false, effort: false },
  });
});

test("a model that cannot inherit warns for both retained and reset effort, without silently choosing off", () => {
  for (const effort of ["inherit", "high"]) {
    const routing = fresh();
    routing.setEffort("team", "d5", effort);
    let parent = "off";
    const panel = panelFor(routing, {
      models: () => [...models, { ref: "local/plain", levels: ["off"] }],
      parentThinking: () => parent,
    });
    panel.handleInput("e");
    panel.handleInput("m");
    panel.handleInput("plain");
    const at = cell(panel, "local/plain");
    parent = "high";
    if (effort === "inherit") click(panel, at);
    else panel.handleInput("\r");
    assert.equal(routing.slot("team", "d5").model, "local/plain");
    assert.equal(routing.slot("team", "d5").effort, "inherit");
    assert.equal(colorOf(panel, "new Agents cannot start"), "warning");
    const warning = noteOf(panel);
    assert.match(warning, /cannot inherit parent thinking \(high\)\. Set effort to off/);
    if (effort === "high") assert.match(warning, /Changed high to inherit/);
    panel.handleInput("\x1b[C");
    assert.equal(routing.slot("team", "d5").effort, "off");
    assert.doesNotMatch(text(panel), /cannot start/);
    click(panel, cell(panel, "‹ off"));
    assert.equal(colorOf(panel, "new Agents cannot start"), "warning");
    parent = "off";
    panel.handleInput("\x1b[C");
    panel.handleInput("\x1b[D");
    assert.equal(routing.slot("team", "d5").effort, "inherit");
    assert.doesNotMatch(text(panel), /cannot start/);
  }
});

test("reset confirms the change even when the restored model cannot inherit", () => {
  const routing = fresh();
  routing.usePreset("wide");
  routing.setEffort("wide", "d5", "off");
  const panel = panelFor(routing, { models: () => [{ ref: "cloud/d5", levels: ["off"] }] });
  panel.handleInput("e");
  hint(panel, "R")();
  assert.equal(routing.slot("wide", "d5").effort, "inherit");
  assert.equal(colorOf(panel, "Reset to settings"), "warning");
  assert.match(noteOf(panel), /wide d5: new Agents cannot start/);
});

test("inherit warns for unsupported parent off, not for enabled rounding or capping", () => {
  for (const parent of ["off", "minimal", "max"]) {
    const routing = fresh();
    routing.setEffort("team", "d5", "inherit");
    const panel = panelFor(routing, {
      models: () => [{ ref: "local/reasoning", levels: ["high"] }],
      parentThinking: () => parent,
    });
    panel.handleInput("e");
    panel.handleInput("m");
    click(panel, cell(panel, "local/reasoning"));
    assert.equal(routing.slot("team", "d5").model, "local/reasoning");
    assert.equal(routing.slot("team", "d5").effort, "inherit");
    if (parent === "off") {
      assert.equal(colorOf(panel, "new Agents cannot start"), "warning");
      assert.match(noteOf(panel), /Choose a fixed effort/);
    } else assert.equal(colorOf(panel, "uses local/reasoning"), "success");
  }
});

test("the picker uses one catalogue for rows and counts, but checks again on click", () => {
  const routing = fresh();
  let reads = 0;
  const panel = panelFor(routing, { models: () => (++reads === 1 ? models : []) });
  panel.handleInput("e");
  panel.handleInput("m");
  panel.handleInput("cloud");
  reads = 0;
  const rows = panel.render(80, 40).map(flat);
  assert.match(rows.join("\n"), /filter: cloud▏ +1 of 3$/m);
  assert.equal(reads, 1);
  const row = rows.findIndex((line) => line.includes("cloud/d5"));
  assert.ok(row >= 0);
  click(panel, { row, column: rows[row].indexOf("cloud/d5") });
  assert.equal(routing.slot("team", "d5").model, "local/d5");
  assert.match(text(panel), /The selected model is no longer available in Pi/);
});

test("every key on the bottom edge can be clicked, and does something", () => {
  const RIGHT = "\x1b[C";
  const DOWN = "\x1b[B";
  const saves = [];
  const start = (keys) => {
    const routing = fresh();
    const panel = panelFor(routing, undefined, (scope) => saves.push(scope));
    for (const key of keys) {
      panel.handleInput(key);
      panel.render(80, 40);
    }
    const outcome = () => [text(panel), hintsOf(panel), routing.enabled, saves.splice(0)];
    return { panel, outcome };
  };
  const buttons = (panel) =>
    panel.hints().flatMap((each) => (each.also ? [each, each.also] : [each]));
  const sent = (key) => ({ Enter: "\r", Tab: "\t" })[key] ?? key.toLowerCase();
  const seen = new Set();
  for (const keys of [
    [],
    [DOWN],
    [RIGHT],
    ["o"],
    ["e"],
    ["e", RIGHT],
    ["e", "m"],
    ["e", "m", DOWN],
  ]) {
    const { panel, outcome } = start(keys);
    const idle = outcome();
    for (const { key, action } of buttons(panel)) {
      if (!action) {
        assert.match(key, /^[↑↓←→]+$/u, "only a hint for moving is no button");
        continue;
      }
      seen.add(key);
      const [pressed, clicked] = [start(keys), start(keys)];
      pressed.panel.handleInput(sent(key));
      const byKey = pressed.outcome();
      const { length } = clicked.panel.render(80, 40);
      buttons(clicked.panel)
        .find((each) => each.key === key)
        .action(length);
      assert.deepEqual(clicked.outcome(), byKey, `${key} after ${JSON.stringify(keys)}`);
      assert.notDeepEqual(byKey, idle, `${key} after ${JSON.stringify(keys)}`);
    }
  }
  assert.deepEqual([...seen].sort(), ["E", "Enter", "G", "M", "O", "R", "Tab", "W"]);
});

test("the model picker offers only the keys that have a model to act on", () => {
  const panel = panelFor(fresh());
  panel.handleInput("e");
  panel.handleInput("m");
  assert.equal(hintsOf(panel), "↑↓ choose · Enter use");
  for (const letter of "cloud/d5") panel.handleInput(letter);
  assert.match(text(panel), /▸ cloud\/d5/);
  assert.equal(hintsOf(panel), "Enter use", "one match leaves nothing to choose");
  panel.handleInput("z");
  assert.match(text(panel), /No matching model/);
  assert.equal(hintsOf(panel), "");
});

test("the picker's rows and keys come from one reading of the model list", () => {
  for (const [painted, later, hints] of [
    [[], models, ""],
    [models, [], "↑↓ choose · Enter use"],
    [[models[0]], models, "Enter use"],
  ]) {
    let list = models;
    const panel = panelFor(fresh(), { models: () => list });
    panel.handleInput("e");
    panel.handleInput("m");
    list = painted;
    const rows = panel.render(80, 40).map(flat).join("\n");
    list = later;
    assert.equal(/No matching model/.test(rows), hints === "");
    assert.equal(
      panel
        .hints()
        .map(({ key, label }) => `${key} ${label}`)
        .join(" · "),
      hints,
    );
  }
});

test("Enter uses the last painted model identity after the live catalogue moves", () => {
  const routing = fresh();
  let catalogue = [models[1], models[2]];
  const panel = panelFor(routing, { models: () => catalogue });
  panel.handleInput("e");
  panel.handleInput("m");
  panel.handleInput("\x1b[B");
  assert.match(text(panel), /▸ cloud\/d5/);
  catalogue = catalogue.toReversed();
  panel.handleInput("\r");
  assert.equal(routing.slot("team", "d5").model, "cloud/d5");
});

test("Enter requires a visible model that Pi still lists", () => {
  const routing = fresh();
  routing.setEnabled(false);
  let catalogue = [models[2]];
  const panel = panelFor(routing, { models: () => catalogue });
  panel.handleInput("e");
  panel.handleInput("m");
  assert.deepEqual(panel.render(80, 0), [], "nothing painted");
  panel.handleInput("\r");
  assert.equal(routing.slot("team", "d5").model, "local/d5");

  assert.match(text(panel), /▸ cloud\/d5/);
  panel.handleInput("\r", 0); // Joinery replaced the last body with title-only chrome.
  assert.equal(routing.slot("team", "d5").model, "local/d5");

  assert.match(text(panel), /▸ cloud\/d5/);
  catalogue = [models[0]];
  panel.handleInput("\r");
  assert.equal(routing.slot("team", "d5").model, "local/d5");
  assert.match(text(panel), /The selected model is no longer available in Pi/);
});

test("the slider turns delegation off only when no work is unfinished, and O toggles it", () => {
  const busy = fresh();
  const panel = panelFor(busy, { unfinished: () => 2 });
  assert.equal(colorOf(panel, "Off"), "dim", "unfinished work dims Off");
  panel.handleInput("o");
  assert.equal(busy.enabled, true);
  assert(
    text(panel)
      .split("\n")
      .every((line) => line.length <= 80),
    "the note wraps within the panel",
  );
  assert.equal(
    noteOf(panel),
    "Cannot turn off: 2 unfinished. Wait for active work or stop it in Agent Detail (Alt+A). For questions, have the parent answer (agent_answer) or release the Agent (agent_kill).",
  );
  assert.equal(colorOf(panel, "Cannot turn off"), "warning");
  panel.handleInput("\x1b[D"); // left to Manual
  panel.handleInput("\x1b[D"); // and to Off, refused
  assert.deepEqual([busy.enabled, busy.mode], [true, "manual"]);
  // Pressing Off previews why it is refused; its release keeps the mode.
  const stop = cell(panel, "○ Off");
  pointer(panel, "press", stop);
  assert.match(guidelineRows(text(panel).split("\n"))[0], /^Cannot turn off: 2 unfinished/);
  assert.equal(colorOf(panel, "agent_answer"), "warning");
  pointer(panel, "release", stop);
  assert.deepEqual([busy.enabled, busy.mode], [true, "manual"]);
  assert.match(text(panel), /^○ Off ╌+ ● Manual/);

  const idle = fresh();
  const off = panelFor(idle);
  off.handleInput("o");
  assert.equal(idle.enabled, false);
  assert.match(text(off), /^● Off ╌+ ○ Manual ─+ ○ Lead/);
  assert.match(noteOf(off), /^The parent model gets no agent_\* tools/, "the slider says enough");
  assert.match(hintsOf(off), /O on$/);
  off.handleInput("O");
  assert.deepEqual([idle.enabled, idle.mode], [true, "lead"], "O restores the mode it had");
  off.handleInput("o");
  off.handleInput("\x1b[C"); // right from Off turns on in the first mode
  assert.deepEqual([idle.enabled, idle.mode], [true, "manual"]);
  assert.equal(idle.preset, "team");
});

test("a short Off refusal marks the advice it leaves out", () => {
  const routing = fresh();
  const panel = panelFor(routing, { unfinished: () => 2 });
  panel.render(30, 5);
  panel.handleInput("o", 5);
  const rows = panel.render(30, 5).map(flat);
  assert.equal(routing.enabled, true);
  assert(rows.some((row) => row.includes("Cannot turn off: 2")));
  assert.match(
    rows.findLast((row) => row.startsWith("▎")),
    /…$/,
  );
  assert.match(noteOf(panel, 30), /Agent Detail \(Alt\+A\).*agent_answer.*agent_kill/);
});

test("the panel fits a short body by scrolling the preset list", () => {
  const saved = settings();
  for (let i = 1; i <= 5; i++) saved.models.presets[`extra-${i}`] = saved.models.presets.wide;
  const routing = new SessionRouting(saved, ["worker"]);
  const panel = panelFor(routing);
  const paint = () => panel.render(60, 11).map(flat);
  const initial = paint();
  assert.equal(initial.length, 11);
  assert(initial.some((row) => /^Presets 1–6 of 7 │/.test(row)));
  assert(initial.some((row) => /^▸ team +● │/.test(row)));
  assert(!initial.some((row) => row.includes("extra-5")), "the last preset starts offscreen");

  for (let i = 0; i < 6; i++) panel.handleInput("\x1b[B", initial.length);
  const scrolled = paint();
  assert.equal(scrolled.length, 11);
  assert(scrolled.some((row) => /^Presets 2–7 of 7 │/.test(row)));
  assert(scrolled.some((row) => /^▸ extra-5 +│/.test(row)));
  assert(
    scrolled.some((row) => row.includes("Slots · extra-5")),
    "the slots follow the highlighted preset",
  );
  panel.handleInput("\r", scrolled.length);
  assert.equal(routing.preset, "extra-5");
});

test("preset ranges and pages follow the rows left by a note, in both layouts", () => {
  const saved = settings();
  for (let i = 1; i <= 7; i++) saved.models.presets[`extra-${i}`] = saved.models.presets.wide;
  const panel = panelFor(new SessionRouting(saved, ["worker"]), { unfinished: () => 1 });
  const split = () => panel.render(58, 10).map(flat).join("\n");
  const stacked = () => panel.render(56, 12).map(flat).join("\n");
  assert.match(split(), /Presets 1–5 of 9/);
  panel.handleInput("o");
  const refused = split();
  assert.match(refused, /Cannot turn off/);
  assert.match(refused, /Presets 1–4 of 9/);
  assert.match(refused, /extra-2/);
  assert.doesNotMatch(refused, /extra-3/);
  panel.handleInput("\x1b[6~");
  assert.match(split(), /▸ extra-3/);
  assert.match(stacked(), /Presets +4–5 of 9/);
  panel.handleInput("\x1b[5~");
  assert.match(stacked(), /▸ extra-1/);
  panel.handleInput("\x1b[F"); // End
  panel.handleInput("o");
  const end = split();
  assert.match(end, /Presets 6–9 of 9/);
  assert.match(end, /▸ extra-7/);
  assert.doesNotMatch(end, /extra-3/);
});

test("a slot page counts only the IDs in Joinery's fitted prefix", () => {
  const panel = panelFor(fresh());
  panel.handleInput("e");
  const rows = panel.render(16, 6).map(flat);
  const fitted = rows.findIndex((row) => row.includes("d3"));
  assert.equal(rows.slice(0, fitted).filter((row) => /d[1-5]/.test(row)).length, 2);
  panel.handleInput("\x1b[6~", fitted);
  assert.match(text(panel), /▸ d3/);
});

test("preview keeps the footprint of a warning longer than every guideline", () => {
  const routing = fresh(`  modes:
    lead: { guideline: Lead. }
    review: { guideline: Review. }`);
  const panel = panelFor(routing, {
    models: () => [{ ref: "provider/reasoning-model", levels: ["low"] }],
    parentThinking: () => "off",
  });
  panel.handleInput("e");
  panel.handleInput("m");
  assert.match(text(panel), /▸ provider\/reasoning-model/);
  panel.handleInput("\r");
  const stop = cell(panel, "○ Review");
  assert.match(text(panel), /cannot inherit/);
  const before = panel.pointerRevision(40);
  pointer(panel, "press", stop);
  assert.match(text(panel), /◉ Review\n\n▎ Review\./);
  assert.equal(panel.pointerRevision(40), before);
});

test("a narrow panel shortens the model and its tag, never the effort it changes", () => {
  const routing = fresh();
  const long = "local/a-very-long-model-name-that-cannot-fit";
  routing.setModel("team", "d1", long);
  const panel = panelFor(routing);
  panel.handleInput("e");
  panel.handleInput("1");
  const painted = (width) => panel.render(width, 40).map(flat);
  const slot = (rows) => rows.find((row) => row.includes("▸ d1"));
  let rows = painted(36);
  assert.equal(slot(rows), "▸ d1  local/a-very-lo…*  !   ‹ low ›");
  assert.equal(slot(rows).length, 36);
  assert.equal(colorOf(panel, "!"), undefined, "an 80-column panel has room for the word");
  assert.match(
    slot(painted(80)),
    /▸ d1 {2}local\/a-very-long-model-name-t…\* {2}unavailable +‹ low ›/,
  );
  panel.handleInput("\x1b[C", rows.length);
  assert.equal(routing.slot("team", "d1").effort, "medium");
  assert.equal(
    slot(painted(36)),
    "▸ d1  local/a-very…*  !  ‹ medium ›*",
    "the changed effort is on screen",
  );

  // Too narrow for any of the model: the effort would be cut off, so a key
  // that would change this slot is refused and says why.
  rows = painted(20);
  panel.handleInput("\x1b[C", rows.length);
  assert.equal(routing.slot("team", "d1").effort, "medium");
  panel.handleInput("r", rows.length);
  assert.equal(routing.slot("team", "d1").model, long);
  assert(painted(80).some((row) => row.includes("Enlarge the terminal to change this")));
  panel.handleInput("\x1b[C", painted(36).length);
  assert.equal(routing.slot("team", "d1").effort, "high");
});

test("a short panel keeps the selected slot and the note, and edits only painted rows", () => {
  const routing = fresh();
  const panel = panelFor(routing, { unfinished: () => 2 });
  const paint = (rows) => panel.render(60, rows).map(flat);
  panel.handleInput("e");
  panel.handleInput("1");
  let rows = paint(4);
  assert.equal(rows.length, 4);
  assert(
    rows.some((row) => /▸ d1 {2}local\/d1/.test(row)),
    "the selected slot shows",
  );

  // d5 was not on the last paint: a blind effort change is refused and says why.
  panel.handleInput("5");
  panel.handleInput("\x1b[C", rows.length);
  assert.equal(routing.slot("team", "d5").effort, "high");
  rows = paint(4);
  assert(
    rows.some((row) => row.includes("Enlarge the terminal to change this")),
    rows.join("\n"),
  );
  assert(
    rows.some((row) => /▸ d5 {2}local\/d5/.test(row)),
    "now it shows",
  );
  panel.handleInput("\x1b[C", rows.length);
  assert.equal(routing.slot("team", "d5").effort, "inherit");
  panel.handleInput("r", 0); // Joinery painted no body rows.
  assert.equal(routing.slot("team", "d5").effort, "inherit");

  // A refusal stays visible in a short presets view.
  panel.handleInput("\t");
  rows = paint(5);
  panel.handleInput("o", rows.length);
  assert.equal(routing.enabled, true);
  rows = paint(5);
  assert(
    rows.some((row) => row.includes("Cannot turn off: 2 unfinished")),
    rows.join("\n"),
  );
});

test("the model filter takes pasted and multi-unit text, never controls", () => {
  const routing = fresh();
  const panel = panelFor(routing);
  panel.handleInput("e");
  panel.handleInput("m");
  panel.handleInput("\x1b[200~clo\nud\x1b[201~");
  assert.match(text(panel), /filter: cloud▏/);
  panel.handleInput("🛠");
  assert.match(text(panel), /filter: cloud🛠▏/);
  panel.handleInput("\x7f");
  assert.match(text(panel), /filter: cloud▏/);
  panel.handleInput("\x1b[3~");
  panel.handleInput("\x07");
  assert.match(text(panel), /filter: cloud▏/);
  panel.handleInput("\r");
  assert.equal(routing.slot("team", "d5").model, "cloud/d5");
});
