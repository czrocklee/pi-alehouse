// Inline shortcut hints on Lantern-owned panels: the shared helper
// contract, and the two Lantern panels that adopt it (Context, Stats).
// Direct source via jiti: no generated runtime, build, sessions, providers or
// network. The recording theme keeps the painted plain text measurable while
// it records the exact fragment colors, so a nested reset is visible here.
import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { createJiti } from "jiti";
import { visibleWidth } from "@earendil-works/pi-tui";
import {
  panelAppearance,
  applyPanelAppearance,
  shortcutHint,
} from "../../../packages/joinery/controls.ts";
import { standaloneStatsHost } from "../../support/stats-view.mjs";

const jiti = createJiti(import.meta.url, { fsCache: false, moduleCache: false });
const { ContextView } = await jiti.import("../../../packages/lantern/context-view.ts");
const { StatsView } = await jiti.import("../../../packages/lantern/stats-view.ts");

/** Paints unstyled text but records every fragment color it was asked for. */
function recordingTheme() {
  const calls = [];
  return {
    calls,
    fg: (tone, text) => {
      calls.push(["fg", tone, text]);
      return text;
    },
    bold: (text) => {
      calls.push(["bold", text]);
      return text;
    },
    bg: (tone, text) => {
      calls.push(["bg", tone, text]);
      return text;
    },
  };
}

/** ANSI theme with separate dim/muted tones and Pi's attribute resets. */
const ansiTheme = {
  fg: (tone, text) =>
    tone === "dim"
      ? `\x1b[37;2m${text}\x1b[22;39m`
      : `\x1b[${tone === "accent" ? 36 : tone === "muted" ? 90 : 37}m${text}\x1b[39m`,
  bold: (text) => `\x1b[1m${text}\x1b[22m`,
  bg: (_tone, text) => `\x1b[44m${text}\x1b[49m`,
  underline: (text) => `\x1b[4m${text}\x1b[24m`,
};

/** Check the effective attributes of every character, not just the presence
 * of an opening SGR that could have been canceled by a nested fragment. */
function assertAnsiStyle(row, fragment, expected) {
  const start = plain(row).indexOf(fragment);
  assert.ok(start >= 0, `missing ${JSON.stringify(fragment)} in ${plain(row)}`);
  const state = new Set();
  const resets = { 22: [1, 2], 24: [4], 39: [36, 37, 90], 49: [44] };
  const sgrOrChar = new RegExp(`${String.fromCharCode(27)}\\[([\\d;]*)m|.`, "g");
  let index = 0;
  for (const [token, params] of row.matchAll(sgrOrChar)) {
    if (params !== undefined) {
      for (const code of params.split(";").map(Number)) {
        if (code === 0) state.clear();
        else if (resets[code]) for (const removed of resets[code]) state.delete(removed);
        else {
          if ([36, 37, 90].includes(code)) for (const fg of resets[39]) state.delete(fg);
          state.add(code);
        }
      }
    } else if (index++ >= start) {
      assert.deepEqual(
        [...state].sort((a, b) => a - b),
        expected,
        `${token} in ${fragment}`,
      );
      if (index === start + fragment.length) return;
    }
  }
  assert.fail(`did not read all of ${fragment}`);
}

const colored = (theme, tone, text) =>
  theme.calls.some(([kind, value, body]) => kind === "fg" && value === tone && body === text);
const bolded = (theme, text) =>
  theme.calls.some(([kind, body]) => kind === "bold" && body === text);
/** No square keycap/button brackets in an owned label. */
const keycaps = (text) => text.match(/\[[A-Za-z0-9↑↓←→]\]/g) ?? [];

const CATEGORIES = ["system", "summary", "messages", "tools", "other"];
const contextSnapshot = () => ({
  usage: { tokens: 5000, contextWindow: 10000, percent: 50 },
  rawTokens: 10000,
  categories: CATEGORIES.map((id) => ({
    id,
    label: id,
    rawTokens: 2000,
    tokens: 1000,
    count: 1,
  })),
  items: Array.from({ length: 12 }, (_, index) => ({
    id: `item:${index}`,
    category: "system",
    label: `source ${index}`,
    kind: "metadata",
    rawTokens: 2000,
    tokens: 1000,
    count: 1,
    rawState: "estimate",
    detail: ["Safe metadata"],
  })),
  allocation: "raw",
  attribution: "complete",
  replay: "selected",
  note: "raw estimates",
});

function mountContext({ theme = recordingTheme(), focused = true, rows = 30 } = {}) {
  // One stable snapshot identity: a fresh object per read is a new epoch, and
  // the view deliberately refuses navigation against an unpainted snapshot.
  const data = contextSnapshot();
  const view = new ContextView({
    theme,
    snapshot: () => data,
    availableRows: () => rows,
    requestRender: () => {},
    close: () => {},
    isFocused: () => focused,
  });
  return { view, lines: (width = 80) => view.render(width).map(plain) };
}

const statsSnapshot = () => ({
  health: "busy",
  elapsedMs: 60000,
  busyMs: 1000,
  models: [
    {
      model: "m0",
      provider: "p",
      requests: 2,
      errors: 0,
      outputTokens: 10,
      cost: 0.1,
      llmMs: 100,
      tps: 5,
      ttftMs: 10,
      ttftSamples: 1,
    },
  ],
  tools: [],
  recentErrors: [],
});

function mountStats({ theme = recordingTheme(), rows = 24 } = {}) {
  const view = new StatsView({
    ...standaloneStatsHost({ terminal: { rows }, requestRender() {} }),
    theme,
    snapshot: statsSnapshot,
    close: () => {},
  });
  return { view, lines: (width = 80) => view.render(width).map(plain) };
}

test("shortcutHint highlights one ASCII mnemonic in place, without repeating it", () => {
  const theme = recordingTheme();
  const label = "Save as global default";
  assert.equal(plain(shortcutHint(theme, label, "g")), label, "plain text is unchanged");
  assert.ok(colored(theme, "accent", "g"), "the mnemonic keeps the accent");
  assert.ok(bolded(theme, "g"), "and is bold");
  assert.ok(colored(theme, "muted", "Save as "), "the body keeps the muted tone");
  assert.deepEqual(keycaps(label), [], "no keycap brackets");

  // Case-insensitive match, still one occurrence: only the first is a key.
  const upper = recordingTheme();
  assert.equal(plain(shortcutHint(upper, "Note", "n")), "Note");
  assert.ok(bolded(upper, "N"));
  // The mnemonic lives inside its own word, never as a repeated prefix.
  const inline = recordingTheme();
  assert.equal(plain(shortcutHint(inline, "note", "n")), "note");
  assert.ok(bolded(inline, "n"));
  assert.ok(colored(inline, "accent", "n"));
  assert.ok(!bolded(inline, "N"), "no duplicated key letter");
  const twice = recordingTheme();
  assert.equal(plain(shortcutHint(twice, "global global", "g")), "global global");
  assert.equal(twice.calls.filter(([kind]) => kind === "bold").length, 1);
});

test("shortcutHint keeps non-mnemonic keys explicit and missing keys click-only", () => {
  for (const [label, key, expected] of [
    ["Settings", "P", "P Settings"],
    ["close", "Esc", "Esc close"],
    ["apply", "Enter", "Enter apply"],
    ["scroll", "↑↓ PgUp/PgDn", "↑↓ PgUp/PgDn scroll"],
    ["view", "1-3/Tab", "1-3/Tab view"],
    ["more", ".", ". more"],
  ]) {
    const theme = recordingTheme();
    assert.equal(plain(shortcutHint(theme, label, key)), expected);
    assert.ok(bolded(theme, key), `${key} keeps the shortcut emphasis`);
    assert.deepEqual(keycaps(expected), []);
  }
  const clickOnly = recordingTheme();
  assert.equal(plain(shortcutHint(clickOnly, "Estimation note")), "Estimation note");
  assert.equal(clickOnly.calls.filter(([kind]) => kind === "bold").length, 0, "no emphasis");
  assert.ok(colored(clickOnly, "muted", "Estimation note"));
  // A bare chord is the explicit form without a label, and adds no padding.
  const bare = recordingTheme();
  assert.equal(shortcutHint(bare, "", "Esc"), shortcutHint(bare, "", "Esc").trimEnd());
  assert.equal(plain(shortcutHint(bare, "", "Esc")), "Esc");
});

test("shortcutHint styling adds no visible columns", () => {
  for (const [label, key] of [
    ["Save as global default", "g"],
    ["workspace default", "W"],
    ["note", "n"],
    ["", "↑↓"],
  ]) {
    const hint = shortcutHint(ansiTheme, label, key);
    assert.equal(visibleWidth(hint), visibleWidth(plain(hint)));
  }
});

test("context footer highlights `notes` in place and hides hints without focus", () => {
  const theme = recordingTheme();
  const { view, lines } = mountContext({ theme });
  const footer = lines().at(-1);
  assert.match(footer, /↑↓ choose · Enter open · Tab view · notes · Esc close/);
  assert.ok(bolded(theme, "n"), "the mnemonic is highlighted inside `notes`");
  assert.ok(colored(theme, "accent", "n"));
  assert.deepEqual(keycaps(footer), []);
  // A detail page names only the keys that work there.
  view.handleInput("\r");
  assert.match(lines().at(-1), /^╰─ (?:↑↓ scroll · )?notes · Esc back ─/u);
  view.dispose();

  const passive = recordingTheme();
  const unfocused = mountContext({ theme: passive, focused: false });
  assert.doesNotMatch(unfocused.lines().at(-1), /↑↓|Enter|Tab|Esc|notes/);
  const hintBold = passive.calls.filter(
    ([kind, body]) => kind === "bold" && ["n", "N", "Esc", "Enter", "Tab", "↑↓"].includes(body),
  );
  assert.deepEqual(hintBold, [], "a passive pin advertises no shortcut keys");
  unfocused.view.dispose();
});

test("context footer paints keys in accent and bold, their words in muted", (t) => {
  const { view } = mountContext({ theme: ansiTheme });
  t.after(() => view.dispose());
  const footer = view.render(80).at(-1);
  assertAnsiStyle(footer, "Enter", [1, 36]);
  assertAnsiStyle(footer, "open", [90]);
  assertAnsiStyle(footer, "n", [1, 36]);
  assertAnsiStyle(footer, "otes", [90]);
  assertAnsiStyle(footer, "·", [2, 37]);
  view.handleInput("n");
  const noteFooter = view.render(80).at(-1);
  assertAnsiStyle(noteFooter, "Esc", [1, 36]);
  assertAnsiStyle(noteFooter, "back", [90]);
});

test("stats marks its selected tab with an underline and names no key beside one", (t) => {
  const { view } = mountStats({ theme: ansiTheme });
  t.after(() => view.dispose());
  const tabs = view.render(80)[0];
  assert.match(plain(tabs), /^╭─ Stats · main session · Overview {2}Models {2}Tools /u);
  assertAnsiStyle(tabs, "Overview", [1, 4, 36]);
  assertAnsiStyle(tabs, "Models", [90]);
});

test("stats footer paints keys in accent and bold, their words in muted, in both chrome modes", (t) => {
  const original = panelAppearance().borderLabels;
  t.after(() => applyPanelAppearance({ borderLabels: original }));
  for (const enabled of [true, false]) {
    applyPanelAppearance({ borderLabels: enabled });
    const { view } = mountStats({ theme: ansiTheme, rows: 11 });
    const footer = view.render(80).at(enabled ? -1 : -2);
    view.dispose();
    for (const key of ["↑↓", "Tab", "n", "Esc"]) assertAnsiStyle(footer, key, [1, 36]);
    for (const label of ["scroll", "view", "otes", "close"]) assertAnsiStyle(footer, label, [90]);
  }
});

test("stats footer drops whole hints as it narrows, the least important first", () => {
  // Low enough that the overview scrolls at any width.
  const { view, lines } = mountStats({ rows: 10 });
  for (const [width, hints] of [
    [80, "↑↓ scroll · Tab view · notes · Esc close"],
    [44, "↑↓ · Tab view · notes · Esc close"],
    [38, "Tab view · notes · Esc close"],
    [28, "Tab · N · Esc close"],
    [24, "Tab · Esc close"],
  ])
    assert.match(lines(width).at(-1), new RegExp(`^╰─ ${hints} ─+╯$`, "u"), `${width} columns`);
  view.dispose();
});

test("styled hints keep panel rows at their exact painted width", () => {
  const context = new ContextView({
    theme: ansiTheme,
    snapshot: contextSnapshot,
    availableRows: () => 30,
    requestRender: () => {},
    close: () => {},
    isFocused: () => true,
  });
  for (const [index, row] of context.render(80).entries())
    assert.equal(visibleWidth(row), 80, `context row ${index}`);
  context.dispose();

  const stats = new StatsView({
    ...standaloneStatsHost({ terminal: { rows: 24 }, requestRender() {} }),
    theme: ansiTheme,
    snapshot: statsSnapshot,
    close: () => {},
  });
  for (const [index, row] of stats.render(80).entries())
    assert.equal(visibleWidth(row), 80, `stats row ${index}`);
  stats.dispose();
});
