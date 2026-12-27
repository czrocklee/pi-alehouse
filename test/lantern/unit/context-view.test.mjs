// Focused pure-view regressions; pinned development SDK, synthetic metadata,
// no sessions, provider requests, runtime generation or filesystem fixtures.
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import {
  colorToRgb,
  matchesKey,
  mixColors,
  setKeybindings,
  TuiAltScreen,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { formatPercent, formatTokens } from "../../../packages/joinery/format.ts";
import { selectedTab } from "../../support/panel-rules.mjs";
import { assertAnsiStyle } from "../../support/panel-style.mjs";

const root = join(import.meta.dirname, "../../..");
const ESC = String.fromCharCode(27);
const sgrBoldReset = new RegExp(`${ESC}\\[(?:1|22)m`, "g");
const sgrBarSegment = new RegExp(`${ESC}\\[([^m]+)m([█░]+)`, "g");
const sgrFgColor = new RegExp(`${ESC}\\[(38;[^m]+)m`);
const jiti = createJiti(import.meta.url, { fsCache: false, moduleCache: false });
const { ContextView, contextSummary } = await jiti.import(
  join(root, "packages/lantern/context-view.ts"),
);
const { collectContextSnapshot } = await jiti.import(
  join(root, "packages/lantern/context-stats.ts"),
);
const { buildSessionProjection } = await import("@earendil-works/pi-coding-agent");
const sdk = dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")));
const { Theme, getThemeByName, loadThemeFromPath, setTerminalColors } = await import(
  join(sdk, "modes/interactive/theme/theme.js")
);
const { CustomEditor } = await import(join(sdk, "modes/interactive/components/custom-editor.js"));
const { KeybindingsManager } = await import(join(sdk, "core/keybindings.js"));
const theme = {
  fg: (_tone, text) => text,
  bold: (text) => text,
  underline: (text) => `${ESC}[4m${text}${ESC}[24m`,
};
const ids = ["system", "summary", "messages", "tools", "other"];
const labels = ["System", "Summary", "Messages", "Tools", "Other"];

function snapshot(overrides = {}) {
  const categories = ids.map((id, index) => ({
    id,
    label: labels[index],
    rawTokens: 2000,
    tokens: 1000,
    count: 1,
  }));
  return {
    usage: { tokens: 5000, contextWindow: 10000, percent: 50 },
    rawTokens: 10000,
    categories,
    items: categories.map((category) => ({
      ...category,
      id: `item:${category.id}`,
      category: category.id,
      label: `${category.label} source`,
      kind: "metadata",
      rawState: category.id === "other" ? "not-applicable" : "estimate",
      detail: ["Safe metadata", "No prompt text"],
    })),
    allocation: "proportional",
    attribution: "complete",
    replay: "selected",
    note: "proportional estimates",
    ...overrides,
  };
}
function mount({
  data = snapshot(),
  rows = 30,
  paintTheme = theme,
  compaction,
  failSnapshot = false,
  focused = false,
  isFocused,
} = {}) {
  let renders = 0,
    closes = 0,
    measured = -1;
  const view = new ContextView({
    theme: paintTheme,
    snapshot: () => {
      if (failSnapshot) throw Error("SECRET ERROR");
      return data;
    },
    availableRows: () => rows,
    requestRender: () => {
      renders++;
    },
    close: () => {
      closes++;
    },
    onRender: (height) => {
      measured = height;
    },
    compaction,
    isFocused: isFocused ?? (() => focused),
  });
  return {
    view,
    get data() {
      return data;
    },
    set data(value) {
      data = value;
    },
    get rows() {
      return rows;
    },
    set rows(value) {
      rows = value;
    },
    get focused() {
      return focused;
    },
    set focused(value) {
      focused = value;
    },
    get renders() {
      return renders;
    },
    get closes() {
      return closes;
    },
    get measured() {
      return measured;
    },
  };
}
function paint(mounted, width = 96) {
  const lines = mounted.view.render(width);
  for (const line of lines)
    assert.equal(visibleWidth(line), Math.max(0, Math.floor(width)), plain(line));
  assert(lines.length <= Math.min(9, Math.max(0, mounted.rows)));
  assert.equal(mounted.measured, lines.length);
  return lines.map(plain);
}
const text = (mounted, width = 96) => paint(mounted, width).join("\n");
const selected = (mounted, width = 96) => selectedTab(mounted.view.render(width));
const click = (mounted, x, y, width = 96) =>
  mounted.view.handleMouse({ type: "click", button: "left", x, y, width, height: 9 });
function tab(mounted, label, width = 96) {
  const top = paint(mounted, width)[0];
  const x = top.indexOf(label);
  assert(x >= 0, top);
  assert.deepEqual(click(mounted, x, 0, width), { handled: true });
}
function many(category = "system", amount = 20) {
  return snapshot({
    items: Array.from({ length: amount }, (_, index) => ({
      id: `row-${index}`,
      category,
      label: `source-${String(index).padStart(2, "0")}`,
      kind: "file",
      rawTokens: amount - index,
      rawState: "estimate",
      tokens: amount - index,
      count: 1,
      detail: [
        "Metadata-only path: 界/é/🦊.ts",
        ...Array.from({ length: 12 }, (_, i) => `safe detail ${i}`),
      ],
    })),
  });
}
function realTheme(appearance, mode = "truecolor", overrides = {}) {
  const fg = {
    accent: overrides.accent ?? (appearance === "dark" ? "#70c0ff" : "#004060"),
    text: appearance === "dark" ? "#ffffff" : "#101010",
    muted: "#888888",
    dim: "#777777",
    borderAccent: "#777777",
    borderMuted: "#777777",
    thinkingXhigh: "#888888",
    success: "#35924a",
    warning: "#c08000",
    error: "#c03030",
  };
  const bg = {
    userMessageBg: overrides.userMessageBg ?? (appearance === "dark" ? "#101010" : "#ffffff"),
    selectedBg: "#888888",
  };
  return new Theme(fg, bg, mode, { appearance });
}

test("compact fixed-height frame, title/tabs in top edge; preferred width never follows long paths", () => {
  const m = mount();
  const lines = paint(m);
  assert.equal(lines.length, 9);
  assert.match(lines[0], /^╭─ Context · All {2}System {2}Summary {2}Messages {2}Tools /);
  assert.doesNotMatch(lines[0], /Other/);
  assert.match(lines.at(-1), /^╰─+╯$/u, "without focus or a problem the edge has nothing to say");
  assert.match(lines[2], /Source +Kind +≈Tokens +Share/);
  assert.match(lines[1], /5\.0k\/10k 50% │$/);
  assert.match(lines.join("\n"), /Other \(unattributed\)/);
  assert.equal(m.view.preferredWidth(500), 96);
  m.data = snapshot({ items: [{ ...snapshot().items[0], label: "path/".repeat(1000) }] });
  assert.equal(m.view.preferredWidth(500), 96);
  assert.equal(m.view.preferredWidth(37), 37);
});

test("Context column labels stay bold and dim with or without keyboard focus", () => {
  const paintTheme = {
    ...theme,
    fg: (role, text) => (role === "dim" ? `${ESC}[37m${text}${ESC}[39m` : text),
    bold: (text) => `${ESC}[1m${text}${ESC}[22m`,
  };
  const m = mount({ paintTheme });
  for (const focused of [false, true]) {
    m.focused = focused;
    const header = m.view.render(96)[2];
    for (const label of ["Source", "Kind", "≈Tokens", "Share"])
      assertAnsiStyle(header, label, [1, 37]);
  }
});

test("bar cells use the remaining width and fixed SDK figures take priority", () => {
  const m = mount();
  const counts = [64, 80, 96, 125].map((width) => {
    const line = paint(m, width)[1];
    assert.match(line, /5\.0k\/10k 50% │$/);
    return (line.match(/[█░]/g) ?? []).length;
  });
  assert.deepEqual(
    counts.slice(1).map((value, index) => value - counts[index]),
    [16, 16, 29],
  );
  let progress = "⠶ ≈42% 8s";
  const compact = mount({ compaction: () => progress });
  assert.match(paint(compact)[1], /█+░+ 5\.0k\/10k · ⠶ ≈42% 8s │$/);
  assert.equal(paint(compact).length, 9);
  tab(compact, "Tools");
  progress = "⣤ 8s";
  assert.match(
    paint(compact)[1],
    /5\.0k\/10k · ⣤ 8s │$/,
    "global compaction status remains visible on every category without an estimate",
  );
  progress = undefined;
  assert.match(paint(compact)[1], /5\.0k\/10k 50% │$/);
});

test("selection changes only bar styling and item list, not segment lengths or total denominator", () => {
  const styles = [];
  const t = realTheme("dark");
  const original = t.style.bind(t);
  t.style = (value, options) => {
    if (/^█+$/.test(value)) styles.push({ value, ...options });
    return original(value, options);
  };
  const m = mount({ paintTheme: t });
  const before = m.view.render(96)[1];
  const segments = styles.splice(0).map(({ value }) => value.length);
  tab(m, "System");
  styles.length = 0;
  const after = m.view.render(96)[1];
  assert.equal(plain(after), plain(before));
  assert.notEqual(
    after.replace(sgrBoldReset, ""),
    before.replace(sgrBoldReset, ""),
    "System selection must emphasize its segment via relative foreground contrast, not bold alone",
  );
  assert.deepEqual(
    styles.map(({ value }) => value.length),
    segments,
  );
  assert(styles[0].bold && !styles[1].bold);
  assert.match(text(m), /System source +metadata +1\.0k +20%/);
  assert.doesNotMatch(text(m), /Tools source/);
});

for (const name of ["All", "System"]) {
  test(`Pi's indexed system theme keeps Context categories distinct on ${name}`, (t) => {
    setTerminalColors({});
    const m = mount({ paintTheme: getThemeByName("system") });
    t.after(() => m.view.dispose());
    if (name !== "All") tab(m, name);
    const bar = m.view.render(96)[1];
    const segment = new RegExp(`${ESC}\\[(38;5;\\d+|39)m(?:${ESC}\\[([12])m)?█+`, "g");
    const used = [...bar.matchAll(segment)];
    assert.equal(used.length, labels.length, bar);
    assert.equal(new Set(used.map(([, fg]) => fg)).size, labels.length, bar);
    assert.deepEqual(
      used.map(([, , intensity]) => intensity),
      labels.map((label) => (name === "All" ? undefined : label === name ? "1" : "2")),
    );
  });
}

test("the Base16 Context bar leaves five distinct category colors to the terminal", () => {
  const path = join(root, "packages/joinery/themes/alehouse-base16-terminal.json");
  for (const mode of ["truecolor", "256color"]) {
    const paintTheme = loadThemeFromPath(path, mode);
    const m = mount({ paintTheme });
    const overview = m.view.render(96)[1];
    const segments = [...overview.matchAll(sgrBarSegment)];
    assert.equal(segments.length, 6, overview);
    const codes = segments.map(([, code]) => code);
    assert.equal(new Set(codes).size, 6, overview);
    for (const code of codes) assert.match(code, /^38;5;\d+$/u);
    assert.equal(codes.at(-1), "38;5;20");
    for (const name of ["System", "Summary", "Messages", "Tools"]) {
      tab(m, name);
      const bar = m.view.render(96)[1];
      assert.equal(plain(bar), plain(overview));
      assert.ok(!bar.includes(`${ESC}[38;2;`), bar);
      const selected = segments[labels.indexOf(name)][2];
      assert.ok(bar.includes(paintTheme.style(selected, { fg: "accent", bold: true })), bar);
      assert.deepEqual(
        [...bar.matchAll(sgrBarSegment)].map(([, code]) => code),
        [...labels.map((label) => (label === name ? "1" : "2")), codes.at(-1)],
        "only the selected segment is bold; its peers recede and free stays unchanged",
      );
    }
    tab(m, "All");
    assert.equal(m.view.render(96)[1], overview);
    m.data = snapshot({ categories: snapshot().categories.filter((c) => c.id !== "summary") });
    assert.deepEqual(
      [...m.view.render(96)[1].matchAll(sgrBarSegment)].map(([, code]) => code),
      codes.toSpliced(1, 1),
      "hiding Summary must not shift later colors",
    );
    m.view.dispose();
  }
});

test("a single indexed endpoint also rules out an RGB interpolation", () => {
  for (const overrides of [{ accent: 6 }, { userMessageBg: 18 }]) {
    const paintTheme = realTheme("dark", "truecolor", overrides);
    const m = mount({ paintTheme });
    const bar = m.view.render(96)[1];
    const used = [...bar.matchAll(sgrBarSegment)].filter(([, , cells]) => cells.startsWith("█"));
    assert.equal(used.length, 5, bar);
    const allowed = ["accent", "muted", "text"].map((tone) => paintTheme.getFgAnsi(tone));
    for (const [, code] of used) assert.ok(allowed.includes(`${ESC}[${code}m`), bar);
    m.view.dispose();
  }
});

test("category alpha tiers are identity-stable, adapt to dark/light and never use the free tier", () => {
  for (const appearance of ["dark", "light"])
    for (const mode of ["truecolor", "256color"]) {
      const t = realTheme(appearance, mode);
      const seen = [],
        free = [];
      const style = t.style.bind(t),
        fg = t.fg.bind(t);
      t.style = (value, options) => {
        if (/^█+$/.test(value)) seen.push(options.fg);
        return style(value, options);
      };
      t.fg = (tone, value) => {
        if (/^░+$/.test(value)) free.push(tone);
        return fg(tone, value);
      };
      const m = mount({ paintTheme: t });
      const lines = m.view.render(96);
      const colors = seen.slice(0, 5).map(colorToRgb);
      assert.equal(new Set(colors.map(JSON.stringify)).size, 5);
      assert.deepEqual(free, ["dim"]);
      const brightness = colors.map(({ r, g, b }) => r + g + b);
      for (let i = 1; i < 5; i++)
        assert(
          appearance === "dark"
            ? brightness[i] < brightness[i - 1]
            : brightness[i] > brightness[i - 1],
        );
      const bar = lines[1];
      const coloredSegments = [...bar.matchAll(sgrBarSegment)];
      assert.equal(coloredSegments.length, 6, bar);
      assert(
        coloredSegments.slice(0, 5).every((match) => match[1] !== coloredSegments[5][1]),
        "used is visibly separate from free even after quantization",
      );
      const before = colors[3];
      m.data = snapshot({
        categories: snapshot().categories.map((c) =>
          c.id === "summary" ? { ...c, rawTokens: 0, tokens: 0, count: 0 } : c,
        ),
      });
      seen.length = 0;
      m.view.render(96);
      assert.deepEqual(
        colorToRgb(seen[2]),
        before,
        "Tools tier must not shift when Summary is hidden",
      );
    }
});

test("every selected category reaches full alpha, System selection dims peers above the free tier", () => {
  const alpha = [1, 0.86, 0.72, 0.58, 0.44];
  for (const appearance of ["dark", "light"])
    for (const mode of ["truecolor", "256color"]) {
      const t = realTheme(appearance, mode),
        seen = [];
      const style = t.style.bind(t);
      t.style = (value, options) => {
        const rendered = style(value, options);
        if (/^█+$/.test(value)) seen.push({ value, fg: options.fg, rendered });
        return rendered;
      };
      const m = mount({ paintTheme: t });
      const baseline = m.view.render(96)[1];
      const baselineColors = seen.splice(0).map(({ fg }) => colorToRgb(fg));
      const freeColor = t.fg("dim", "░").match(sgrFgColor)[1];
      for (let selected = 0; selected < 4; selected++) {
        tab(m, labels[selected]);
        seen.length = 0;
        const bar = m.view.render(96)[1];
        assert.equal(plain(bar), plain(baseline));
        for (let index = 0; index < 5; index++) {
          const expected = index === selected ? 1 : Math.max(0.44, alpha[index] * 0.75);
          assert.deepEqual(
            colorToRgb(seen[index].fg),
            colorToRgb(mixColors(t.colors.userMessageBg, t.colors.accent, expected, "srgb")),
          );
          assert.notEqual(
            seen[index].rendered.match(sgrFgColor)[1],
            freeColor,
            `${appearance}/${mode}/${ids[selected]}: every occupied segment remains distinct from free`,
          );
        }
        if (selected === 0) {
          assert.deepEqual(colorToRgb(seen[0].fg), baselineColors[0]);
          assert.notDeepEqual(
            colorToRgb(seen[1].fg),
            baselineColors[1],
            "System emphasis changes peer colors, not just bold",
          );
        }
      }
      tab(m, "All");
      seen.length = 0;
      m.view.render(96);
      assert.deepEqual(
        seen.map(({ fg }) => colorToRgb(fg)),
        baselineColors,
        "overview restores identity-fixed alpha tiers",
      );
    }
});

test("the notes compare raw estimates with the SDK total whole, at every width", () => {
  const data = snapshot({
    rawTokens: 185000,
    usage: { tokens: 202000, contextWindow: 404000, percent: 50 },
  });
  for (const width of [28, 32, 48, 64, 80, 96]) {
    const m = mount({ data, focused: true });
    assert.doesNotMatch(text(m, width), /185k/, "the list leaves the comparison to the notes");
    m.view.handleInput("n");
    assert.match(allTextPages(m, width), /Raw estimates 185k · SDK total 202k · scaled to match/);
  }
});

test("missing concrete theme colors fall back to semantic used colors, never dim free", () => {
  const calls = [];
  const m = mount({
    paintTheme: {
      ...theme,
      fg: (tone, value) => {
        calls.push({ tone, value });
        return value;
      },
    },
  });
  paint(m);
  assert.equal(calls.filter(({ value }) => /^█+$/.test(value)).length, 5);
  assert(calls.filter(({ value }) => /^█+$/.test(value)).every(({ tone }) => tone !== "dim"));
  assert(calls.some(({ tone, value }) => tone === "dim" && /^░+$/.test(value)));
});

test("zero tabs hide; System first; selected category becoming zero returns to overview", () => {
  const m = mount();
  tab(m, "Summary");
  assert.equal(selected(m), "Summary");
  m.data = snapshot({
    categories: [...snapshot().categories]
      .reverse()
      .map((c) => (c.id === "summary" ? { ...c, rawTokens: 0, tokens: 0, count: 0 } : c)),
  });
  const lines = paint(m);
  assert.match(lines[0], /Context · All {2}System {2}Messages {2}Tools/);
  assert.doesNotMatch(lines[0], /Summary|Other/);
  assert.equal(selected(m), "All");
  // Counted metadata is not hidden merely because its raw text is zero.
  m.data = snapshot({
    categories: snapshot().categories.map((c) => (c.id === "summary" ? { ...c, rawTokens: 0 } : c)),
  });
  assert.match(paint(m)[0], /Summary/);
});

test("whole padded tabs click; hover does not select; All returns to the overview", () => {
  for (const padding of [-1, "Tools".length]) {
    const m = mount();
    const top = paint(m)[0],
      at = top.indexOf("Tools");
    assert.equal(
      m.view.handleMouse({ type: "move", x: at, y: 0, width: 96, height: 9 }),
      undefined,
    );
    assert.equal(selected(m), "All");
    click(m, at + padding, 0);
    assert.equal(selected(m), "Tools");
    assert.equal(click(m, paint(m)[0].indexOf("Context"), 0), undefined, "the title is no tab");
    assert.equal(selected(m), "Tools");
    tab(m, "All");
    assert.equal(selected(m), "All");
    assert.match(text(m), /Other \(unattributed\)/);
  }
});

test("initial token sorting, stable numeric refresh order/scroll anchor, tab changes may re-sort", () => {
  const m = mount({ data: many() });
  tab(m, "System");
  let lines = paint(m);
  assert(lines[3].includes("source-00") && lines[4].includes("source-01"));
  let bottom = lines.at(-1);
  click(m, bottom.indexOf("›"), lines.length - 1);
  lines = paint(m);
  assert.match(lines[3], /source-05/);
  m.data = { ...m.data, items: m.data.items.map((row, i) => ({ ...row, tokens: i * 10000 })) };
  assert.match(paint(m)[3], /source-05/, "numeric refresh does not reorder");
  m.data = { ...m.data, items: m.data.items.filter((row) => row.id !== "row-0") };
  assert.match(paint(m)[3], /source-05/, "removal above the viewport preserves its row identity");
  tab(m, "Tools");
  tab(m, "System");
  assert.match(paint(m)[3], /source-19/, "changing category allows fresh descending token order");
  bottom = paint(m).at(-1);
  assert.match(bottom, /1–5 of 19 ›/);
});

function secondPage(t, focused = false) {
  const m = mount({ data: { ...many(), attribution: "partial" }, focused });
  t.after(() => m.view.dispose());
  tab(m, "System");
  click(m, paint(m).at(-1).indexOf("›"), 8);
  assert.match(paint(m)[3], /▸ source-05/);
  return m;
}

test("the current Context tab returns to the clicked source across a refresh without taking focus", (t) => {
  const m = secondPage(t);
  click(m, 5, 5);
  const detail = paint(m);
  assert.match(detail[2], /source-07/);
  // Remove an earlier source and change weights so a fresh sort would reverse the list.
  m.data = {
    ...m.data,
    items: m.data.items.slice(1).map((row, index) => ({ ...row, tokens: index + 1 })),
  };
  assert.equal(click(m, detail[0].indexOf("System"), 0), undefined, "wait for the new paint");
  assert.match(paint(m)[2], /source-07/);
  tab(m, "System");
  const list = paint(m);
  assert.match(list[3], /source-05/);
  assert.match(list[5], /▸ source-07/);
  assert.doesNotMatch(list.at(-1), /Esc|Enter|Tab|↑↓/);
  click(m, 5, 5);
  tab(m, "All");
  assert.match(paint(m)[3], /▸ Other/);
  assert.match(paint(m)[4], /source-19/, "a different tab still starts in fresh token order");
});

test("a held Context tab return does nothing if its detail disappears before release", (t) => {
  const m = secondPage(t);
  click(m, 5, 5);
  const x = paint(m)[0].indexOf("System");
  const send = (type) =>
    m.view.handleMouse({ type, button: "left", x, y: 0, width: 96, height: 9, clickCount: 1 });
  send("press");
  m.data = { ...m.data, items: m.data.items.filter((row) => row.id !== "row-7") };
  const list = paint(m);
  assert.match(list[3], /source-05/);
  send("release");
  send("click");
  assert.equal(m.closes, 0);
  assert.deepEqual(paint(m), list);
});

test("the current All tab returns from Notes without resetting the list", (t) => {
  const m = mount({ data: { ...many(), attribution: "partial" } });
  t.after(() => m.view.dispose());
  click(m, paint(m).at(-1).indexOf("›"), 8);
  const list = paint(m);
  assert.match(list.at(-1), /6–10 of/);
  click(m, list.at(-1).indexOf("notes"), 8);
  assert.match(paint(m)[2], /Notes/);
  tab(m, "All");
  assert.deepEqual(paint(m), list);
});

test("Esc returns to the clicked Context source and Enter reopens it", (t) => {
  const m = secondPage(t, true);
  click(m, 5, 5);
  assert.match(paint(m)[2], /source-07/);
  m.view.handleInput("\x1b");
  const list = paint(m);
  assert.match(list[3], /source-05/);
  assert.match(list[5], /▸ source-07/);
  m.view.handleInput("\r");
  assert.match(paint(m)[2], /source-07/);
});

test("the arrows page only where there is more; keyboard/wheel navigate and clamp", () => {
  const m = mount({ data: many() });
  tab(m, "System");
  let lines = paint(m);
  const bottom = lines.length - 1;
  assert.match(lines.at(-1), /─ 1–5 of 20 › ─╯$/);
  assert.equal(click(m, lines.at(-1).indexOf("of"), bottom), undefined, "the figures do nothing");
  click(m, lines.at(-1).indexOf("›") - 1, bottom);
  lines = paint(m);
  assert.match(lines.at(-1), /─ ‹ 6–10 of 20 › ─╯$/);
  click(m, lines.at(-1).indexOf("‹") + 1, bottom);
  assert.match(paint(m).at(-1), /─ 1–5 of 20 ›/);
  m.view.handleInput("\x1b[6~");
  assert.match(paint(m).at(-1), /6–10 of 20/);
  m.view.handleInput("\x1b[5~");
  assert.match(paint(m).at(-1), /1–5 of 20/);
  m.view.handleMouse({ type: "wheel", wheelDelta: 999, x: 3, y: 4, width: 96, height: 9 });
  assert.match(paint(m).at(-1), /─ ‹ 16–20 of 20 ─╯$/);
  m.view.handleInput("\x1b[A");
  assert.match(paint(m).at(-1), /16–20 of 20/);
});

test("item metadata details replace the body without growing height, Esc returns then closes", () => {
  const m = mount({ data: many(), focused: true });
  tab(m, "System");
  const before = paint(m);
  click(m, 10, 3);
  let lines = paint(m);
  assert.equal(lines.length, before.length);
  assert.match(lines[2], /source-00/);
  assert.match(lines.join("\n"), /not provider token accounting/);
  assert.match(lines.at(-1), /↑↓ scroll · notes · Esc back ─+╯$/);
  assert.match(lines[3], /┃$/, "a text says where it is beside its rows");
  m.view.handleInput("\x1b[6~");
  lines = paint(m);
  assert.equal(lines.length, before.length);
  assert.match(lines.join("\n"), /safe detail/);
  assert.match(lines[3], /│$/);
  m.view.handleInput("\x1b");
  assert.match(paint(m)[2], /Source +Kind/);
  assert.equal(m.closes, 0);
  m.view.handleInput("\x1b");
  assert.equal(m.closes, 1);
});

test("focused keyboard categories/selection/details and printable input never dismiss", () => {
  const m = mount({ data: many(), focused: true });
  paint(m);
  m.view.handleInput("\t");
  assert.equal(selected(m), "System");
  m.view.handleInput("\x1b[C");
  assert.equal(selected(m), "Summary");
  m.view.handleInput("\x1b[D");
  assert.equal(selected(m), "System");
  m.view.handleInput("\x1b[B");
  paint(m);
  m.view.handleInput("\r");
  assert.match(paint(m)[2], /source-01/);
  m.view.handleInput("ordinary typing");
  assert.equal(m.closes, 0);
  m.view.handleInput("\x1b");
  paint(m);
  m.view.handleInput("\x1b[Z");
  assert.equal(selected(m), "All");
});

test("letters and jumps move as the arrows do, whatever the letter's case", () => {
  const m = mount({ data: many(), focused: true });
  const press = (key) => {
    m.view.handleInput(key);
    return paint(m);
  };
  paint(m);
  for (const [next, previous] of [
    ["l", "h"],
    ["L", "H"],
  ]) {
    press(next);
    assert.equal(selected(m), "System");
    press(previous);
    assert.equal(selected(m), "All");
  }
  press("l");
  for (const key of ["j", "J"]) press(key);
  assert.equal(m.view.cursor, 2);
  for (const key of ["k", "K"]) press(key);
  assert.equal(m.view.cursor, 0);
  assert.match(press("\x1b[F").at(-1), /‹ 16–20 of 20 ─╯$/);
  assert.equal(m.view.cursor, 19);
  assert.match(press("\x1b[H").at(-1), / 1–5 of 20 › ─╯$/);
  assert.equal(m.view.cursor, 0);
  press("N");
  assert(m.view.showingNote, "an action letter works in either case too");
  const end = press("\x1b[F");
  assert.doesNotMatch(end.at(-1), /›/, "End reaches the last line of a text page");
  press("\x1b[H");
  assert.equal(m.view.detailOffset, 0);
});

test("a click on a hint does what its key does", () => {
  const at = (m, label) => paint(m).at(-1).indexOf(label);
  const open = () => mount({ data: many(), focused: true });
  let m = open();
  click(m, at(m, "Enter open"), 8);
  assert.equal(m.view.detail?.id, "category:other", "the selected row opens");
  click(m, at(m, "Esc back"), 8);
  assert.equal(m.view.detail, undefined);
  click(m, at(m, "Tab view"), 8);
  assert.equal(selected(m), "System");
  click(m, at(m, "notes"), 8);
  assert(m.view.showingNote);
  click(m, at(m, "Esc back"), 8);
  assert.equal(m.closes, 0);
  click(m, at(m, "Esc close"), 8);
  assert.equal(m.closes, 1);
  m = open();
  assert.equal(click(m, at(m, "↑↓"), 8), undefined, "moving has no single click");
  assert.equal(click(m, at(m, " · "), 8), undefined, "a separator is no target");
});

test("context occupancy uses the theme color for its unrounded percentage", () => {
  const tinted = (percent) => {
    const calls = [];
    const m = mount({
      data: snapshot({ usage: { tokens: 5000, contextWindow: 10000, percent } }),
      paintTheme: { ...theme, fg: (tone, value) => (calls.push([tone, value]), value) },
    });
    const bar = paint(m)[1];
    const share = bar.match(/(\S+) │$/)[1];
    return [share, calls.find(([, text]) => text === share)];
  };
  assert.deepEqual(tinted(69.9), ["69%", ["success", "69%"]]);
  assert.deepEqual(tinted(70), ["70%", ["warning", "70%"]]);
  assert.deepEqual(tinted(93), ["93%", ["error", "93%"]]);
});

test("tab changes retire unpainted row activation until repaint; Esc and painted navigation still work", () => {
  for (const pointer of [false, true]) {
    const m = mount();
    tab(m, "System");
    const system = paint(m);
    if (pointer) click(m, system[0].indexOf("Summary"), 0);
    else m.view.handleInput("\x1b[C");
    const renders = m.renders;
    m.view.handleInput("\r");
    assert.equal(
      m.renders,
      renders,
      "Enter must not open the previous tab's stale row before repaint",
    );
    assert.equal(click(m, 5, 3), undefined, "previously painted row targets are retired too");
    const summary = paint(m);
    assert.equal(selected(m), "Summary");
    assert.match(summary[2], /Source +Kind/);
    m.view.handleInput("\r");
    assert.match(paint(m)[2], /Summary source/, "a fresh paint restores row activation");
    m.view.handleInput("\x1b");
    paint(m);
    m.view.handleInput("\x1b[D");
    m.view.handleInput("\r");
    m.view.handleInput("\x1b");
    assert.equal(m.closes, 1, "Esc still closes immediately while waiting for the next paint");
  }
  const m = mount({ data: many() });
  tab(m, "System");
  paint(m);
  for (let index = 1; index <= 3; index++) {
    m.view.handleInput("\x1b[B");
    paint(m);
  }
  m.view.handleInput("\r");
  assert.match(
    paint(m)[2],
    /source-03/,
    "successive native paints preserve ordinary keyboard navigation",
  );
});

test("pinned Enter parsing accepts raw carriage return and opens the painted row's details", () => {
  assert.equal(matchesKey("\r", "enter"), true);
  assert.equal(matchesKey("\r", "return"), true, "the pinned SDK also supports the old alias");
  const m = mount();
  tab(m, "System");
  const before = paint(m);
  assert.match(before[2], /Source +Kind/);
  m.view.handleInput("\r");
  const after = paint(m);
  assert.equal(after.length, before.length);
  assert.match(after[2], /System source/);
  assert.match(after.join("\n"), /Safe metadata/);
  m.view.handleInput("\x1b");
  assert.match(paint(m)[2], /Source +Kind/);
  assert.equal(m.closes, 0);
});

test("overview lists safe source items, filters the same table by tab and opens item details directly", () => {
  const m = mount();
  assert.match(text(m), /System source/);
  assert.match(text(m), /Messages source/);
  const lines = paint(m),
    y = lines.findIndex((line) => line.includes("System source"));
  click(m, 5, y);
  assert.match(paint(m)[2], /System source/);
  assert.match(text(m), /Safe metadata/);
  m.view.handleInput("\x1b");
  tab(m, "Messages");
  assert.match(text(m), /Messages source/);
  assert.doesNotMatch(text(m), /System source|Other \(unattributed\)/);
});

test("narrow tab labels retain every live category and every padding cell stays clickable", () => {
  const m = mount();
  const top = paint(m, 28)[0];
  assert.match(top, / · A S Σ M T/);
  for (const [label, beside] of [
    ["S", 0],
    ["S", 1],
    ["T", 0],
    ["T", 1],
  ]) {
    click(m, top.indexOf(` ${label}`, 11) + 1 + beside, 0, 28);
    assert.equal(selected(m, 28), label);
  }
  assert.match(text(m, 28), /Tools source/);
});

test("resize, invalidation, empty paint and compact modes retire every old target", () => {
  const m = mount({ data: many() });
  tab(m, "System");
  const before = paint(m),
    oldNext = before.at(-1).indexOf("›");
  assert(oldNext > 0, "there is a target to retire");
  m.rows = 3;
  paint(m);
  const renders = m.renders;
  assert.equal(click(m, oldNext, 8), undefined);
  assert.equal(click(m, 91, 0), undefined);
  assert.equal(click(m, before[0].indexOf("Tools"), 0), undefined);
  assert.equal(m.renders, renders);
  m.rows = 30;
  paint(m);
  m.view.invalidate();
  assert.equal(click(m, 10, 3), undefined);
  paint(m);
  paint(m, 0);
  assert.equal(click(m, 10, 3), undefined);
  paint(m);
  const oldTools = paint(m)[0].indexOf("Tools");
  paint(m, 32);
  assert.equal(click(m, oldTools, 0, 32), undefined);
  assert.equal(
    click(m, 29, 0, 96),
    undefined,
    "mismatching stale bounds cannot hit the new close tail",
  );
  m.rows = 2;
  assert.equal(click(m, 29, 0, 32), undefined, "unpainted shrink cannot activate old controls");
});

test("a 9-to-6-row terminal or stack-budget shrink keeps the cursor painted and Enter actionable", () => {
  for (const page of [0, 1]) {
    const paintTheme = realTheme("dark");
    const m = mount({ rows: 9, data: many(), paintTheme, focused: true });
    tab(m, "System");
    paint(m);
    if (page) {
      m.view.handleInput("\x1b[6~");
      paint(m);
    }
    for (let index = 0; index < 4; index++) {
      m.view.handleInput("\x1b[B");
      paint(m);
    }
    const selected = `source-${String(page * 5 + 4).padStart(2, "0")}`;
    assert.match(paint(m)[7], new RegExp(selected), "cursor initially occupies the fifth body row");
    m.rows = 6; // availableRows also changes when another stack member takes space.
    let lines = paint(m);
    assert.equal(lines.length, 6);
    assert.match(
      lines[4],
      new RegExp(selected),
      "the reduced viewport must still paint the selected row",
    );
    assert(
      m.view.render(96)[4].includes(paintTheme.getFgAnsi("accent") + selected),
      "the visible row retains its selection emphasis",
    );
    const anchor = lines[3];
    m.data = {
      ...m.data,
      items: m.data.items.map((item, index) => ({ ...item, tokens: index * 1000 })),
    };
    lines = paint(m);
    assert.equal(
      lines[3].match(/source-\d+/)[0],
      anchor.match(/source-\d+/)[0],
      "numeric refresh preserves the new scroll anchor",
    );
    m.rows = 9;
    assert.equal(
      paint(m)[3].match(/source-\d+/)[0],
      anchor.match(/source-\d+/)[0],
      "growing the viewport does not reset a still-valid anchor",
    );
    m.rows = 6;
    paint(m);
    m.view.handleInput("\r");
    assert.match(
      paint(m)[2],
      new RegExp(selected),
      "raw Enter opens the selected item's details after resize",
    );
  }
});

test("all narrow/short sizes are bounded, the compact fallback has no phantom actions", () => {
  const m = mount({ paintTheme: realTheme("dark"), data: many() });
  for (const width of [0, 1, 2, 3, 4, 8, 9, 12, 20, 27, 28, 32, 50, 96])
    for (const rows of [0, 1, 2, 3, 4, 5, 6, 8, 9, 20]) {
      m.rows = rows;
      const lines = paint(m, width);
      if ((rows < 6 || width < 28) && lines.length) {
        assert.equal(click(m, Math.max(0, width - 3), 0, width), undefined);
        if (width > 20) assert.match(lines.join("\n"), /Context/);
      }
    }
});

test("a source arriving under a held button never clicks what moved there", () => {
  let moved = 0;
  for (let width = 50; width <= 80; width++)
    for (let cell = 0; cell < 5; cell++) {
      const m = mount({ data: many("system", 4), rows: 11, focused: true });
      const edge = paint(m, width).at(-1);
      if (!edge.includes("notes")) continue; // Only its key had room.
      const x = edge.indexOf("notes") + cell;
      const send = (type) =>
        m.view.handleMouse({ type, button: "left", x, y: 8, width, height: 9, clickCount: 1 });
      send("press");
      m.data = many("system", 5); // With the unattributed row, one more than fits.
      const after = paint(m, width);
      send("release");
      send("click");
      const same = after.at(-1).slice(x - cell, x - cell + 5) === "notes";
      if (!same) moved++;
      assert.equal(m.closes, 0, after.at(-1));
      assert.equal(/ Notes /.test(text(m, width)), same, after.at(-1));
    }
  assert(moved > 0, "some width moves the hints");
});

test("Enter open, held while the list changes, opens the source it was pressed for or none", () => {
  const data = many("system", 4);
  const send = (m, type, x) =>
    m.view.handleMouse({ type, button: "left", x, y: 8, width: 96, height: 9, clickCount: 1 });
  for (const [items, opened] of [
    [data.items.toReversed(), /source-00/],
    [data.items.slice(1), undefined],
  ]) {
    const m = mount({ data, rows: 11, focused: true });
    paint(m);
    m.view.handleInput("\x1b[B"); // Past the unattributed row.
    const x = paint(m).at(-1).indexOf("open");
    assert.match(text(m), /▸ source-00/);
    send(m, "press", x);
    m.data = { ...data, items };
    assert.equal(paint(m).at(-1).indexOf("open"), x);
    send(m, "release", x);
    send(m, "click", x);
    if (opened) assert.match(paint(m)[2], opened);
    assert.equal(/Esc back/.test(text(m)), !!opened, "a source that is gone opens no other");
  }
});

test("a key ends a press, and click-only hosts stop at the list after a double click on back", () => {
  const data = many("system", 3);
  data.items[0].detail = [];
  const m = mount({ data, focused: true });
  const at = (label) => paint(m).at(-1).indexOf(label);
  const send = (type, x, clickCount = 1) =>
    m.view.handleMouse({ type, button: "left", x, y: 8, width: 96, height: 9, clickCount });
  const x = at("notes");
  send("press", x);
  m.view.handleInput("\t");
  assert.equal(at("notes"), x);
  send("click", x);
  assert.doesNotMatch(text(m), / Notes /);
  m.view.handleInput("\r");
  const back = at("back");
  assert.ok(back >= 0);
  send("click", back, 1);
  assert.equal(at("Enter open"), back);
  send("click", back, 2);
  assert.equal(m.closes, 0);
  assert.match(text(m), /Esc close/);
});

test("a small panel shows whole figures or none, and Esc still names and leaves its layer", () => {
  const data = snapshot({ usage: { tokens: 52_000, contextWindow: 200_000, percent: 26 } });
  for (const focused of [false, true])
    for (const rows of [2, 5])
      for (let width = 1; width < 28; width++) {
        const lines = text(mount({ data, rows, focused }), width);
        const figures = lines.replace(/[^\d./k%]/gu, " ").trim();
        assert.match(figures, /^(?:52k\/200k(?: 26%)?)?$/, `${width}: ${lines}`);
      }
  const m = mount({ data, rows: 9, focused: true });
  paint(m);
  m.view.handleInput("n");
  assert.match(text(m), /Esc back/);
  m.rows = 5;
  for (const [label, closes] of [
    ["Esc back", 0],
    ["Esc close", 1],
  ]) {
    const line = paint(m)[1];
    assert(line.includes(label), line);
    click(m, line.indexOf("Esc"), 1);
    assert.equal(m.closes, closes);
  }
});

test("five available rows show one line; six rows restore visible interactive body and controls", () => {
  const m = mount({ rows: 5 });
  const fallback = paint(m);
  assert.equal(fallback.length, 3);
  assert.match(fallback[1], /^│ Context · 5\.0k\/10k 50% +│$/);
  m.focused = true;
  assert.match(paint(m)[1], /^│ Context · 5\.0k\/10k 50% +Esc close │$/);
  for (let width = 9; width <= 96; width++)
    assert.match(paint(m, width)[1], /Esc/, "a focused panel always says how to leave");
  paint(m);
  assert.equal(click(m, 15, 0), undefined);
  m.focused = false;
  m.rows = 6;
  const full = paint(m);
  assert.equal(full.length, 6);
  assert.match(full[2], /Source/);
  tab(m, "System");
  paint(m);
  m.view.handleInput("\r");
  assert.match(paint(m)[2], /System source/);
});

test("optional table columns yield before digits; labels and metadata are terminal-safe", () => {
  const malicious = snapshot();
  malicious.items = [
    {
      ...malicious.items[0],
      tokens: 123456789,
      label: "path\x1b[31m-界/é/🦊\nfile",
      kind: "meta\rdata",
      body: "SECRET BODY",
      detail: ["safe\x1b]8;;https://invalid\x07-meta\nnext"],
    },
  ];
  const m = mount({ data: malicious });
  tab(m, "System");
  assert.match(text(m), /path-界\/é\/🦊 file/);
  assert.doesNotMatch(text(m), /SECRET BODY|https:\/\//);
  assert(!text(m).includes(ESC));
  const tight = text(m, 28);
  assert.doesNotMatch(tight, /Kind|Share/);
  assert.match(tight, /123M/);
  click(m, 4, 3, 28);
  assert.match(text(m, 96), /safe-meta next/);
});

test("unknown totals remain unknown, with no fabricated 0% or free-window bar", () => {
  const data = snapshot({
    usage: { tokens: null, contextWindow: 10000, percent: null },
    allocation: "raw",
  });
  data.categories = data.categories.map((c) => ({ ...c, tokens: null }));
  data.items = data.items.map((item) => ({ ...item, tokens: null }));
  const m = mount({ data });
  const lines = paint(m);
  assert.match(lines[1], /Usage unknown +\?\/10k │$/);
  assert.doesNotMatch(lines.join("\n"), /%|░|█/);
  assert.match(lines[2], /≈Raw/);
  assert.doesNotMatch(lines[2], /Share|SDK tokens/);
  tab(m, "System");
  assert.match(paint(m)[3], /2\.0k/);
});

test("zero context window is unknown, never a displayed zero capacity or fabricated occupancy", () => {
  for (const tokens of [null, 5000])
    for (const rows of [5, 30]) {
      const m = mount({
        rows,
        data: snapshot({
          usage: { tokens, contextWindow: 0, percent: 0 },
          allocation: tokens === null ? "raw" : "proportional",
        }),
      });
      const lines = paint(m),
        rendered = lines.join("\n");
      assert.match(rendered, tokens === null ? /\?\/\? +│/ : /5\.0k\/\? +│/);
      assert.doesNotMatch(rendered, /\/0(?:\D|$)|(?:^|[^\d])0%|█|░/);
      if (rows >= 6) {
        assert.match(lines[1], /Usage unknown/);
        tab(m, "Tools");
        assert.match(paint(m)[1], tokens === null ? /\?\/\? │$/ : /5\.0k\/\? │$/);
      }
    }
});

test("widening a paged Context list never displaces its clickable warning", (t) => {
  const data = snapshot({ attribution: "partial" });
  const item = data.items[0];
  data.items = Array.from({ length: 12 }, (_, i) => ({ ...item, id: `source:${i}` }));
  const m = mount({ data, focused: true, rows: 6 });
  t.after(() => m.view.dispose());
  for (let width = 28; width <= 40; width++) {
    const edge = paint(m, width).at(-1);
    assert.match(edge, /! (?:N|notes) · Esc/u, `${width}: ${edge}`);
    click(m, edge.indexOf("!"), 5, width);
    assert.match(paint(m, width)[2], /Notes/);
    m.view.handleInput(ESC);
  }
});

test("unattributed usage stays occupied and an empty passive list can return from notes", (t) => {
  const m = mount({
    data: snapshot({
      categories: [],
      items: [],
      allocation: "unattributed",
      attribution: "partial",
    }),
    focused: true,
  });
  t.after(() => m.view.dispose());
  const lines = paint(m);
  assert.match(lines[1], /█+░+/);
  assert.match(lines[3], /No sources yet\./);
  assert.match(lines[0], /^╭─ Context ─/u, "without a category there is no tab to choose");
  assert.match(lines.at(-1), /^╰─ ! notes · Esc close ─/u, "only the keys that work are shown");
  m.focused = false;
  const narrow = paint(m, 28);
  click(m, narrow.at(-1).indexOf("notes"), 8, 28);
  assert.match(paint(m, 28)[2], /Notes/);
  tab(m, "All", 28);
  assert.deepEqual(paint(m, 28), narrow);
});

// Real compositor/input routing with an unstarted terminal. Explicit paints
// model the interval before the SDK's scheduled nextTick/animation frame.
function nativeTui() {
  const tui = new TuiAltScreen({ rows: 30, columns: 120, write() {}, hideCursor() {} }, false);
  tui.stopped = true;
  return tui;
}
function overlays(tui) {
  return tui.compositeOverlays(
    Array(tui.terminal.rows).fill(" ".repeat(tui.terminal.columns)),
    tui.terminal.columns,
    tui.terminal.rows,
  );
}

test("passive native overlay never steals focus or advertises keys, including detail and focus transfer", () => {
  const tui = nativeTui();
  const keys = new KeybindingsManager(); // Defaults only, no user configuration.
  setKeybindings(keys);
  const editor = new CustomEditor(tui, { borderColor: (value) => value, selectList: {} }, keys);
  let escapes = 0,
    submits = 0;
  editor.onEscape = () => {
    escapes++;
  };
  editor.onSubmit = () => {
    submits++;
  };
  tui.setFocus(editor);
  let handle;
  const m = mount({ isFocused: () => handle?.isFocused() ?? false });
  handle = tui.showOverlay(m.view, { width: 96, nonCapturing: true });
  overlays(tui);
  assert.equal(tui.getFocusedComponent(), editor);
  assert.doesNotMatch(text(m), /↑↓|Enter|Tab|Esc|\bnotes\b/);
  tui.handleTerminalInput("\x1b");
  editor.setText("synthetic draft");
  tui.handleTerminalInput("\r");
  assert.equal(escapes, 1);
  assert.equal(submits, 1);
  assert.equal(m.closes, 0);
  click(m, 5, 3);
  paint(m);
  assert(m.view.detail);
  assert.doesNotMatch(text(m), /Esc back/);
  handle.focus();
  overlays(tui);
  assert.match(text(m), /Esc back/);
  handle.unfocus();
  overlays(tui);
  assert.equal(tui.getFocusedComponent(), editor);
  assert.doesNotMatch(text(m), /Esc|Enter|Tab|↑↓/);
  tui.handleTerminalInput("\x1b");
  assert.equal(escapes, 2);
  assert(m.view.detail);
  handle.setHidden(true);
  m.view.invalidate();
  assert.equal(click(m, 5, 3), undefined);
  handle.setHidden(false);
  overlays(tui);
  assert.equal(tui.getFocusedComponent(), editor);
  assert.doesNotMatch(text(m), /Esc/);
  handle.focus();
  overlays(tui);
  tui.handleTerminalInput("\x1b");
  overlays(tui);
  assert.equal(m.view.detail, undefined);
  assert.match(text(m), /↑↓ choose · Enter open · Tab view · notes · Esc close/);
  handle.hide();
  m.view.dispose();
});

test("boundary pages preserve the painted cursor and prepaint Enter at both ends", () => {
  for (const boundary of ["top", "bottom"]) {
    const m = mount({ data: many("system", 12) });
    tab(m, "System");
    paint(m);
    if (boundary === "bottom") {
      m.view.handleInput("\x1b[6~");
      paint(m);
      m.view.handleInput("\x1b[6~");
      paint(m);
    }
    m.view.handleInput("\x1b[B");
    paint(m);
    const { cursor, offset } = m.view,
      renders = m.renders;
    m.view.handleInput(boundary === "top" ? "\x1b[5~" : "\x1b[6~");
    assert.equal(m.view.cursor, cursor);
    assert.equal(m.view.offset, offset);
    assert.equal(m.renders, renders);
    m.view.handleInput("\r");
    assert.equal(m.view.detail.id, `row-${cursor}`);
  }
});

test("native wheel and Down bursts accumulate without scrolling the primary transcript or stale activation", () => {
  for (const input of ["wheel", "down"]) {
    const tui = nativeTui();
    const m = mount({ data: many() });
    tab(m, "System");
    const handle = tui.showOverlay(m.view, {
      width: 96,
      anchor: "bottom-right",
      nonCapturing: true,
    });
    handle.focus();
    overlays(tui);
    const primary = tui.getPrimaryScrollView();
    primary.updateLayout(200, 30, () => {});
    primary.scrollTo(50);
    let routed = 0;
    const route = tui.routeWheel.bind(tui);
    tui.routeWheel = (...args) => {
      routed++;
      return route(...args);
    };
    const bounds = tui.renderedOverlayLayouts[0];
    const wheel = `\x1b[<65;${bounds.col + 6};${bounds.row + 5}M`;
    for (let i = 0; i < 3; i++) {
      tui.handleTerminalInput(input === "wheel" ? wheel : "\x1b[B");
      assert.equal(m.view.cursor, i + 1);
      tui.handleTerminalInput("\r");
      assert.equal(m.view.detail, undefined);
      assert.equal(click(m, 5, 3), undefined);
    }
    assert.equal(primary.scrollTop, 50);
    assert.equal(routed, 0);
    tui.handleTerminalInput("\x1b[A");
    assert.equal(m.view.cursor, 2, "direction reversal also accumulates");
    overlays(tui);
    tui.handleTerminalInput("\r");
    assert.equal(m.view.detail.id, "row-2");
    overlays(tui);
    for (let i = 0; i < 3; i++) tui.handleTerminalInput(wheel);
    assert.equal(m.view.detailOffset, 3, "detail scrolling can burst too");
    assert.equal(primary.scrollTop, 50);
    assert.equal(routed, 0);
    handle.hide();
    m.view.dispose();
  }
});

test("pending tab/detail transitions consume in-panel wheels but cannot use old activation targets", () => {
  for (const change of ["tab", "detail", "invalidate", "snapshot", "shrink"]) {
    const m = mount({ data: many() });
    tab(m, "System");
    paint(m);
    if (change === "tab") m.view.handleInput("\t");
    if (change === "detail") m.view.handleInput("\r");
    if (change === "invalidate") m.view.invalidate();
    if (change === "snapshot") m.data = { ...m.data };
    if (change === "shrink") m.rows = 6;
    const cursor = m.view.cursor,
      detail = m.view.detail;
    m.view.handleInput("\x1b[B");
    m.view.handleInput("\r");
    assert.equal(m.view.cursor, cursor);
    assert.equal(m.view.detail, detail);
    assert.equal(click(m, 5, 3), undefined);
    const result = m.view.handleMouse({
      type: "wheel",
      wheelDelta: 1,
      x: 5,
      y: 3,
      width: 96,
      height: 9,
    });
    assert.deepEqual(
      result,
      ["tab", "detail", "snapshot"].includes(change) ? { handled: true } : undefined,
    );
    assert.equal(m.view.cursor, cursor);
  }
  const m = mount({ data: many() });
  tab(m, "System");
  paint(m);
  m.view.handleInput("\x1b[6~");
  m.view.handleInput("\x1b[6~");
  m.view.handleInput("\x1b[5~");
  assert.equal(m.view.offset, 5);
  assert.equal(m.view.cursor, 5);
  m.view.handleInput("\r");
  assert.equal(m.view.detail, undefined);
  paint(m);
  m.view.handleInput("\r");
  assert.equal(m.view.detail.id, "row-5");
});

function stateSnapshot(allocation, attribution, replay) {
  const data = snapshot({
    allocation,
    attribution,
    replay,
    note: `Full synthetic note: ${"heuristic provider caveat 界/é ".repeat(18)}END-NOTE`,
  });
  if (allocation === "raw") data.usage = { tokens: null, contextWindow: 10000, percent: null };
  if (allocation !== "proportional") {
    data.items = data.items.map((row) => ({ ...row, tokens: null }));
    data.categories = data.categories.map((row) => ({
      ...row,
      tokens: row.id === "other" && allocation === "unattributed" ? 5000 : null,
    }));
  }
  return data;
}

test("the headers name the basis, partial data points at the notes, and the notes are whole at 28 columns", () => {
  for (const allocation of ["proportional", "unattributed", "raw"])
    for (const attribution of ["complete", "partial"])
      for (const replay of ["selected", "observed", "unknown"])
        for (const width of [28, 48, 96])
          for (const rows of [6, 9]) {
            const m = mount({ data: stateSnapshot(allocation, attribution, replay), rows });
            const partial = attribution === "partial";
            for (const surface of ["overview", "category", "detail"]) {
              if (surface === "category") {
                const top = paint(m, width)[0];
                const label = { 28: " S ", 48: " Sys ", 96: " System " }[width];
                click(m, top.indexOf(label) + 1, 0, width);
              }
              if (surface === "detail") {
                paint(m, width);
                click(m, 5, 3, width);
              }
              const lines = paint(m, width);
              if (surface !== "detail")
                assert.match(lines[2], allocation === "proportional" ? /≈Tokens/ : /≈Raw/);
              if (allocation !== "proportional")
                assert.doesNotMatch(lines.join("\n"), /scaled|proportional/);
              if (partial) assert.match(lines.at(-1), /─ ! notes ─/);
              else assert.doesNotMatch(lines.at(-1), /notes/);
              assert.doesNotMatch(lines.at(-1), /Esc|Enter|Tab|↑↓/);
            }
            // Without focus only a problem is worth a click; keys open the rest.
            if (partial) click(m, paint(m, width).at(-1).indexOf("notes"), rows - 1, width);
            else m.view.handleInput("n");
            assert.match(paint(m, width)[2], /^│ Notes +│$/);
            const expected = [
              `Allocation: ${allocation} · attribution: ${attribution} · replay: ${replay}`,
              `Raw estimates 10k · SDK total ${allocation === "raw" ? "?" : "5.0k"}`,
              allocation === "proportional" ? "· scaled to match" : "· not scaled",
              m.data.note,
            ].join(" ");
            assert.equal(
              allTextPages(m, width).replace(/\s+/gu, ""),
              expected.replace(/\s+/gu, ""),
              "the entire note, not just its first/last fragments, is accessible",
            );
            assert.doesNotMatch(text(m, width), /Esc back/);
            m.view.handleInput("\x1b");
            assert.equal(m.view.showingNote, false);
            assert.equal(m.closes, 0, "leaving the notes keeps the panel open");
            m.rows = 5;
            for (const compactWidth of [27, width])
              assert.match(
                text(m, compactWidth),
                allocation === "raw" ? /Context · \?\/10k/ : /Context · 5\.0k\/10k/,
              );
          }
});

test("unattributed known raw sources remain visible, while only Other paints the occupied SDK total", () => {
  const seen = [],
    t = realTheme("dark"),
    style = t.style.bind(t);
  t.style = (value, options) => {
    if (/^█+$/.test(value)) seen.push(options.fg);
    return style(value, options);
  };
  const m = mount({ data: stateSnapshot("unattributed", "partial", "unknown"), paintTheme: t });
  const lines = paint(m);
  assert.match(lines[2], /≈Raw +SDK tokens/);
  assert.match(lines[3], /Other \(unattributed\).*— +5\.0k/);
  assert.equal(seen.length, 1);
  assert.deepEqual(
    colorToRgb(seen[0]),
    colorToRgb(mixColors(t.colors.userMessageBg, t.colors.accent, 0.44, "srgb")),
  );
  tab(m, "System");
  assert.match(paint(m)[3], /System source.*2\.0k +\?/);
  click(m, 5, 3);
  assert.match(text(m), /Raw estimate 2\.0k/);
  assert.match(text(m), /SDK allocation \? tokens/);
  assert.doesNotMatch(text(m), /(?:^|[^\d])0%|proportional/);
});

test("note state is structured, not guessed from prose; note controls are safe and focused hints track focus", () => {
  const m = mount({
    data: snapshot({
      allocation: "raw",
      attribution: "partial",
      replay: "unknown",
      note: "scaled proportional complete \x1b[31mUNTRUSTED\x1b[0m\nlast\x07word",
    }),
    focused: true,
  });
  assert.match(paint(m).at(-1), / ! notes · Esc close /);
  m.view.handleInput("n");
  m.view.handleInput("\r");
  assert.equal(m.view.detail, undefined);
  paint(m);
  assert.match(text(m), /UNTRUSTED last word/);
  assert(!text(m).includes(ESC));
  assert.match(paint(m).at(-1), /Esc back/);
  m.focused = false;
  assert.doesNotMatch(paint(m).at(-1), /Esc back/);
  m.view.handleInput("\x1b");
  paint(m);
  m.view.handleInput("\r");
  assert(m.view.detail);
  paint(m);
  m.view.handleInput("n");
  paint(m);
  assert(m.view.showingNote);
});

test("5040 and null share the footer's compact formatter and unknown token/percent/window sentinels", () => {
  for (const tokens of [5040, null])
    for (const contextWindow of [10000, 0]) {
      const usage = { tokens, contextWindow, percent: tokens === null ? null : 50.4 };
      const m = mount({
        data: snapshot({ usage, allocation: tokens === null ? "raw" : "proportional" }),
      });
      // Footer uses precision:compact with no trimKZero. Compare the same sample,
      // not independently sampled SDK usage or a separate accounting calculation.
      const expected = `${formatTokens(tokens)}/${contextWindow ? formatTokens(contextWindow) : "?"}${contextWindow && tokens !== null ? " 50%" : ""}`;
      assert(paint(m)[1].includes(expected));
      m.rows = 5;
      assert(text(m).includes(expected));
    }
});

for (const field of ["allocation", "tokens"]) {
  test(`a nested refresh while reading table ${field} keeps the newer column widths`, (t) => {
    const data = many();
    let barPainted = false;
    const m = mount({
      data,
      paintTheme: {
        ...theme,
        fg(_tone, text) {
          if (text.startsWith("░")) barPainted = true;
          return text;
        },
      },
    });
    t.after(() => m.view.dispose());
    if (field === "allocation") paint(m); // Exercise both cached and cold widths.
    const next = many();
    next.items[0].kind = "long-kind-name";
    const source = field === "allocation" ? data : data.usage;
    const value = source[field];
    Object.defineProperty(source, field, {
      get() {
        if (barPainted && m.data === data) {
          m.data = next;
          paint(m);
        }
        return value;
      },
    });
    assert.match(text(m), /long-kind-name/);
    assert.match(text(m), /long-kind-name/, "a later frame keeps the new measurement");
  });
}

// Observe the metadata actually read, independent of how the view builds cells.
function countItemReads(items, field) {
  let reads = 0;
  for (const item of items) {
    const value = item[field];
    Object.defineProperty(item, field, {
      enumerable: true,
      get() {
        reads++;
        return value;
      },
    });
  }
  return () => reads;
}

test("stable 4000-row animation frames reuse ordering and metrics and format only viewport cells", () => {
  const data = many("system", 4000);
  data.categories = data.categories.map((row) =>
    row.id === "other" ? { ...row, rawTokens: 0, tokens: 0, count: 0 } : row,
  );
  const m = mount({ data, paintTheme: realTheme("dark"), focused: true });
  const labels = countItemReads(data.items, "label");
  const kinds = countItemReads(data.items, "kind");
  paint(m);
  const categories = countItemReads(data.items, "category");
  const estimates = countItemReads(data.items, "rawState");
  assert.equal(labels(), 5);
  assert.ok(kinds() <= 4000 + 5, "measure each item once and draw only the viewport");
  const measured = kinds();
  const metrics = m.view.metrics,
    rows = m.view.rows;
  for (let frame = 0; frame < 10; frame++) paint(m);
  assert.equal(labels(), 5 + 50);
  assert.ok(kinds() - measured <= 50);
  assert.equal(m.view.metrics, metrics);
  assert.equal(m.view.rows, rows);
  m.view.handleInput("\x1b[B");
  const highlighted = m.view.render(96)[4];
  assert(highlighted.includes(m.view.options.theme.getFgAnsi("accent") + "source-01"));
  assert.equal(m.view.metrics, metrics);
  paint(m, 28);
  assert.equal(m.view.metrics, metrics);
  m.view.handleInput("\x1b[6~");
  paint(m);
  assert.ok(categories() <= 13 * m.view.viewport, "navigation and resize must not rescan sources");
  assert.ok(estimates() <= 13 * m.view.viewport, "cache missing weights across paints");
  const anchor = m.view.rows[m.view.offset].id;
  m.data = {
    ...m.data,
    items: m.data.items
      .filter((row) => row.id !== "row-0")
      .map((row) => ({ ...row, tokens: 123456789 })),
  };
  assert.match(paint(m)[3], /123M/);
  assert.equal(m.view.rows[m.view.offset].id, anchor);
  assert.notEqual(m.view.metrics, metrics);
  m.view.handleInput("\r");
  assert.equal(m.view.detail.id, anchor);
});

// Public collector + public SDK projection, entirely synthetic Anthropic-style
// history. No session, history file, provider runtime or model call is created.
function anthropicFixture() {
  const physical = {
    provider: "anthropic-fixture",
    api: "anthropic-messages",
    id: "claude-synthetic",
    contextWindow: 200000,
  };
  const virtual = {
    provider: "synthetic-route",
    api: "pi-virtual",
    id: "virtual-synthetic",
    contextWindow: 200000,
  };
  const usage = { tokens: 52000, contextWindow: 200000, percent: 26 };
  const rawUsage = { tokens: null, contextWindow: 200000, percent: null };
  const block = (text) => ({ type: "text", text });
  const assistant = (content) => ({
    role: "assistant",
    provider: physical.provider,
    api: physical.api,
    model: physical.id,
    content,
    usage: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 30 },
    stopReason: "stop",
    timestamp: 0,
  });
  const messages = [
    {
      role: "system",
      content: "",
      toolsAdded: [
        {
          name: "read",
          description: "Synthetic declaration",
          parameters: { type: "object", properties: { path: { type: "string" } } },
        },
      ],
      timestamp: 0,
    },
  ];
  for (let i = 0; i < 41; i++)
    messages.push(
      { role: "user", content: `Synthetic user ${i}: ${"u".repeat(400 + i * 4)}`, timestamp: 0 },
      assistant([
        { type: "thinking", thinking: "r".repeat(80 + i * 4), thinkingSignature: `synthetic-${i}` },
        block("a".repeat(120 + i * 4)),
        {
          type: "toolCall",
          id: `call-${i}`,
          name: "read",
          arguments: { path: `synthetic/src/file-${i}.ts` },
        },
      ]),
      {
        role: "toolResult",
        toolCallId: `call-${i}`,
        toolName: "read",
        content: [block("t".repeat(800 + i * 4))],
        isError: false,
        timestamp: 0,
      },
    );
  const opaque = assistant([
    {
      type: "thinking",
      thinking: "[Reasoning redacted]",
      redacted: true,
      thinkingSignature: "SYNTHETIC_OPAQUE",
    },
  ]);
  const chain = (values) =>
    values.map((message, index) => ({
      type: "message",
      id: `synthetic-entry-${index}`,
      parentId: index ? `synthetic-entry-${index - 1}` : null,
      timestamp: "2026-01-01T00:00:00.000Z",
      message,
    }));
  const entries = chain([...messages, opaque]);
  const collect = (values, options = {}, model = physical) =>
    collectContextSnapshot(
      {
        model,
        sessionManager: {
          buildSessionProjection: () => buildSessionProjection(values),
          getBranch() {
            throw Error("No raw history");
          },
        },
        getSystemPrompt: () => "Synthetic effective system prompt. ".repeat(60),
        getContextUsage() {
          throw Error("Do not resample supplied usage");
        },
      },
      { usage, now: 0, ...options },
    );
  return {
    entries,
    messages,
    chain,
    collect,
    usage,
    rawUsage,
    physical,
    virtual,
    baseline: collect(chain(messages)),
    main: collect(entries),
    raw: collect(entries, { usage: rawUsage }),
    unknown: collect(entries, { replayModel: null }, virtual),
    observed: collect(entries, { replayModel: physical, replaySource: "active-request" }, virtual),
  };
}

function allTextPages(m, width) {
  const collected = new Map();
  for (;;) {
    const lines = paint(m, width);
    lines
      .slice(3, -1)
      .forEach((line, index) =>
        collected.set(m.view.detailOffset + index, line.slice(2, -2).trim()),
      );
    const before = m.view.detailOffset;
    m.view.handleInput("\x1b[6~");
    if (m.view.detailOffset === before) break;
  }
  return [...collected]
    .sort(([a], [b]) => a - b)
    .map(([, value]) => value)
    .join(" ");
}

function assertVisibleBasis(m, width) {
  const lines = paint(m, width),
    header = lines[2];
  const proportional = m.data.allocation === "proportional";
  assert.match(header, proportional ? /≈Tokens/ : /≈Raw/);
  if (!proportional) assert.doesNotMatch(header, /Share/);
  for (
    let index = m.view.offset;
    index < Math.min(m.view.rows.length, m.view.offset + m.view.viewport);
    index++
  ) {
    const row = m.view.rows[index],
      line = lines[3 + index - m.view.offset];
    const raw =
      row.rawState === "estimate"
        ? formatTokens(row.rawTokens)
        : row.rawState === "not-applicable"
          ? "—"
          : "?";
    const tokens = row.rawState === "unknown" ? null : row.tokens;
    const sdk = formatTokens(tokens);
    const primary = proportional ? sdk : raw;
    const secondary = proportional
      ? tokens !== null && m.data.usage.tokens
        ? formatPercent((tokens / m.data.usage.tokens) * 100)
        : "?"
      : sdk;
    const tail =
      header.includes("Share") || header.includes("SDK tokens")
        ? `${primary} ${secondary}`
        : primary;
    assert(
      line.slice(2, -2).trimEnd().replace(/ +/g, " ").endsWith(tail),
      `${m.data.allocation}/${width}: ${line} expected ${tail}`,
    );
    if (width === 28 && !proportional) assert.doesNotMatch(header, /SDK tokens/);
  }
  return lines;
}

test("41-round signed Anthropic + opaque collector snapshots retain known raw and the unchanged SDK ledger", () => {
  const f = anthropicFixture(),
    before = JSON.stringify(f.entries);
  assert.equal(f.messages.length, 124);
  assert(
    f.messages
      .filter((message) => message.role === "assistant")
      .every((message) => !Object.hasOwn(message.usage, "reasoning")),
  );
  assert.equal(f.baseline.allocation, "proportional");
  assert.equal(f.main.allocation, "unattributed");
  const sources = f.main.items.filter(
    (row) => row.category !== "other" && row.kind !== "reasoning-unknown",
  );
  assert.equal(sources.length, 207);
  assert.deepEqual(
    sources,
    f.baseline.items.map((row) => ({ ...row, tokens: null })),
  );
  assert(sources.every((row) => row.rawState === "estimate" && row.rawTokens > 0));
  assert.equal(f.main.rawTokens, f.baseline.rawTokens);
  assert.deepEqual(f.main.usage, f.usage);
  assert(
    f.main.items.filter((row) => row.category !== "other").every((row) => row.tokens === null),
  );
  assert.equal(f.main.items.find((row) => row.kind === "reasoning-unknown").rawState, "unknown");
  assert.equal(f.main.items.find((row) => row.category === "other").rawState, "not-applicable");
  for (const ledger of [f.main.items, f.main.categories])
    assert.equal(
      ledger.reduce((sum, row) => sum + (row.tokens ?? 0), 0),
      52000,
    );
  assert.equal(f.raw.allocation, "raw");
  assert(f.raw.items.every((row) => row.tokens === null));
  assert(!f.raw.items.some((row) => row.category === "other"));
  assert.deepEqual(
    [f.unknown.allocation, f.observed.allocation],
    ["unattributed", "unattributed"],
    "observing identity cannot invent opaque weight",
  );
  const withoutOpaque = [
    f.collect(f.chain(f.messages), { replayModel: null }, f.virtual),
    f.collect(f.chain(f.messages), { replayModel: f.physical }, f.virtual),
  ];
  assert.deepEqual(
    withoutOpaque.map((data) => data.allocation),
    ["unattributed", "proportional"],
  );

  for (const data of [f.baseline, f.main, f.raw])
    for (const width of [28, 48, 96])
      for (const rows of [6, 9]) {
        const m = mount({ data, rows });
        // Every source's value is checked through real paged cells, including the
        // unknown placeholder and Other's raw dash after the SDK column is dropped.
        let visible = 0;
        for (;;) {
          assertVisibleBasis(m, width);
          visible += Math.min(m.view.viewport, m.view.rows.length - m.view.offset);
          const beforeOffset = m.view.offset;
          m.view.handleInput("\x1b[6~");
          if (m.view.offset === beforeOffset) break;
        }
        assert(visible >= data.items.length);
        for (const category of ["system", "messages", "tools"]) {
          m.view.select(category);
          assertVisibleBasis(m, width);
          m.view.handleInput("\r");
          assert.equal(paint(m, width).length, rows);
          const metadata = allTextPages(m, width).replace(/\s+/gu, " ");
          assert.match(metadata, /SDK allocation/);
          assert.match(metadata, /Raw estimate [\d.]+k? tokens · not provider token accounting/);
          m.view.handleInput("\x1b");
        }
      }
  assert.equal(JSON.stringify(f.entries), before, "synthetic input JSON remains identical");
});

test("regular and fullscreen Context separate raw estimates from SDK occupancy", () => {
  const { baseline, raw, main } = anthropicFixture();
  function compare(data, occupancy) {
    const summary = contextSummary(data, "Regular mode");
    const mounted = mount({ data });
    const overview = paint(mounted);
    mounted.view.dispose();
    assert.equal(summary.split("\n")[1], occupancy);
    assert(overview[1].includes(occupancy), overview[1]);
    return { summary, overview };
  }

  const { summary, overview } = compare(raw, "?/200k");
  assert.match(overview[2], /≈Raw/);
  assert.doesNotMatch(overview[2], /SDK tokens|Share/);
  for (const row of raw.categories.filter((row) => row.rawTokens > 0)) {
    const partial = raw.items.some(
      (item) => item.category === row.id && item.rawState === "unknown",
    );
    const tokens = formatTokens(row.rawTokens, { partial });
    assert(summary.includes(`${row.label}: ≈${tokens} raw tokens`), summary);
  }
  assert.match(summary, /Messages: ≈\S+\+\? raw tokens/);
  assert.doesNotMatch(summary, /≈\?|Other:/);

  const unattributed = compare(main, "52k/200k 26%");
  assert.match(unattributed.overview[2], /≈Raw/);
  assert.match(unattributed.overview[3], /Other \(unattributed\).*— +52k/);
  assert.match(unattributed.summary, /Other: 52k SDK tokens \(unattributed\)/);
  assert.match(unattributed.summary, /System: ≈[\d.]+k? raw tokens/);

  const scaled = compare(baseline, "52k/200k 26%");
  assert.match(scaled.overview[2], /≈Tokens +Share/);
  const system = baseline.categories.find((row) => row.id === "system");
  const tokens = formatTokens(system.tokens);
  assert(scaled.summary.includes(`System: ≈${tokens}\n`));
});

test("unknown proportional sources do not report zero, even when the estimator did not throw", (t) => {
  const invalid = { type: "text", text: { length: NaN } };
  const throws = {
    type: "text",
    get text() {
      throw Error("Synthetic estimator failure");
    },
  };
  const result = (toolName, block) => ({
    role: "toolResult",
    toolCallId: toolName,
    toolName,
    content: [block],
    timestamp: 0,
    isError: false,
  });
  for (const block of [invalid, throws]) {
    const messages = [
      { role: "user", content: "available", timestamp: 0 },
      result("missing", block),
      result("empty", { type: "text", text: "" }),
    ];
    const data = collectContextSnapshot(
      {
        model: { provider: "test", api: "test", id: "test" },
        getSystemPrompt: () => "",
        sessionManager: { buildSessionProjection: () => ({ entries: [{ messages }] }) },
      },
      { usage: { tokens: 100, contextWindow: 1000, percent: 10 } },
    );
    assert.equal(data.attribution, block === invalid ? "complete" : "partial");
    assert.equal(data.allocation, "proportional");
    const before = structuredClone(data);
    const m = mount({ data });
    t.after(() => m.view.dispose());
    assertVisibleBasis(m, 28);
    const lines = paint(m);
    assert.match(lines[1], /100\/1\.0k 10%/);
    assert.match(lines.join("\n"), /User message +user +100 +100%/);
    assert.match(lines.join("\n"), /empty +tool-result +0 +0%/);
    const missing = lines.findIndex((line) => line.includes("missing"));
    assert.match(lines[missing], /missing +tool-result +\? +\?/);
    assert.match(lines.at(-1), /! notes/);
    click(m, 5, missing);
    assert.match(text(m), /SDK allocation \? tokens · ≈ proportional estimates, partial/);
    assert.match(text(m), /Raw estimate \? · unknown/);
    click(m, paint(m).at(-1).indexOf("notes"), 8);
    const notes = allTextPages(m, 96);
    assert.match(notes, /attribution: partial/);
    assert.match(notes, /Raw estimates 3\+\? · SDK total 100/);
    const summary = contextSummary(data, "Regular mode");
    assert.match(summary, /Messages: ≈100\nTools: \?\n/);
    for (const output of [notes, summary]) assert.match(output, /source estimates are unknown/i);
    assert.deepEqual(data, before, "the displayed question marks do not change the ledger");
    tab(m, "Messages");
    assert.match(paint(m).at(-1), /! notes/, "missing weights affect every category's share");
  }
});

test("successful raw zero, estimator failure, unknown reasoning and Other have distinct visible semantics", () => {
  const f = anthropicFixture();
  const makeZero = (content, usage = f.rawUsage) =>
    collectContextSnapshot(
      {
        model: f.physical,
        sessionManager: {
          buildSessionProjection: () => ({
            entries: [
              {
                sourceEntry: { id: "same-zero" },
                messages: [
                  {
                    role: "toolResult",
                    toolCallId: "zero",
                    toolName: "read",
                    content,
                    timestamp: 0,
                    isError: false,
                  },
                ],
              },
            ],
          }),
        },
        getSystemPrompt() {
          throw Error("Unrelated prompt failure makes both snapshots partial");
        },
      },
      { usage, now: 0 },
    );
  const success = makeZero([{ type: "text", text: "" }]);
  const failure = makeZero([
    {
      type: "text",
      get text() {
        throw Error("Synthetic estimator failure");
      },
    },
  ]);
  assert.equal(success.attribution, "partial");
  assert.equal(failure.attribution, "partial");
  assert.equal(success.items[0].id, failure.items[0].id);
  assert.equal(success.items[0].rawTokens, 0);
  assert.equal(failure.items[0].rawTokens, 0);
  assert.equal(success.items[0].rawState, "estimate");
  assert.equal(failure.items[0].rawState, "unknown");
  assert.match(contextSummary(success, "Regular mode"), /Tools: ≈0 raw tokens/);
  assert.match(contextSummary(failure, "Regular mode"), /Tools: \? raw tokens/);
  for (const [data, value, detail] of [
    [success, "0", /Raw estimate 0 tokens/],
    [failure, "?", /Raw estimate \? · unknown/],
  ]) {
    const m = mount({ data });
    assert(paint(m)[3].slice(2, -2).trimEnd().endsWith(value));
    m.view.handleInput("\r");
    assert.match(allTextPages(m, 96), detail);
  }
  const m = mount({ data: f.main });
  paint(m);
  const other = m.view.rows.find((row) => row.category === "other");
  assert.equal(
    other.rawState,
    "not-applicable",
    "synthetic category aggregate must retain non-source semantics",
  );
  m.view.open(other.id);
  paint(m);
  const otherDetail = allTextPages(m, 96);
  assert.match(otherDetail, /SDK allocation 52k tokens/);
  assert.match(otherDetail, /Raw estimate — · not applicable/);
  assert.doesNotMatch(otherDetail, /Raw estimate 0/);
  m.view.open(m.view.rows.find((row) => row.kind === "reasoning-unknown").id);
  paint(m);
  assert.match(allTextPages(m, 28), /Raw estimate \? · unknown/);
  // A missing field in a malformed JS DTO must not silently bless numeric zero.
  const missing = {
    ...failure,
    items: failure.items.map((row) => {
      const item = { ...row };
      delete item.rawState;
      return item;
    }),
  };
  const malformed = mount({ data: missing });
  assert(paint(malformed)[3].slice(2, -2).trimEnd().endsWith("?"));
});

test("fresh nonproportional sorting isolates Other and puts known zero before unknown, independent of SDK magnitude", () => {
  const data = stateSnapshot("unattributed", "partial", "unknown");
  data.items = [
    { ...many().items[0], id: "unknown", rawTokens: 999999, rawState: "unknown", tokens: null },
    { ...many().items[0], id: "zero", rawTokens: 0, rawState: "estimate", tokens: null },
    { ...many().items[0], id: "positive", rawTokens: 9000, rawState: "estimate", tokens: null },
  ];
  data.categories = data.categories.map((row) =>
    row.id === "other" ? { ...row, tokens: 1 } : row,
  );
  const m = mount({ data });
  paint(m);
  assert.deepEqual(
    m.view.rows.map((row) => row.id),
    ["category:other", "positive", "zero", "unknown"],
  );
});

test("4000-row basis/mode refresh rebuilds metrics once without reshuffling old sources, viewport/detail anchors survive", () => {
  const data = many("tools", 4000);
  data.categories = data.categories.filter((row) => row.id !== "other");
  const m = mount({ data });
  paint(m);
  m.view.handleInput("\x1b[6~");
  m.view.handleInput("\x1b[B");
  paint(m);
  const anchor = m.view.rows[m.view.offset].id,
    cursor = m.view.rows[m.view.cursor].id;
  assert.notEqual(cursor, anchor);
  for (const allocation of ["raw", "unattributed", "proportional", "raw"]) {
    const oldMetrics = m.view.metrics;
    m.data = {
      ...data,
      allocation,
      usage: allocation === "raw" ? { ...data.usage, tokens: null, percent: null } : data.usage,
      items: data.items.map((row, index) => ({
        ...row,
        rawTokens: index === 5 ? 123456789 : index,
        tokens: allocation === "proportional" ? index : null,
      })),
    };
    assertVisibleBasis(m, 96);
    assert.notEqual(m.view.metrics, oldMetrics);
    assert.equal(m.view.rows[m.view.offset].id, anchor);
    assert.equal(m.view.rows[m.view.cursor].id, cursor);
    const metrics = m.view.metrics,
      rows = m.view.rows;
    const labels = countItemReads(m.data.items, "label");
    const categories = countItemReads(m.data.items, "category");
    const rawTokens = countItemReads(m.data.items, "rawTokens");
    for (let frame = 0; frame < 10; frame++) paint(m);
    assert.equal(labels(), 50);
    assert.ok(rawTokens() <= 50, "only viewport cells read item estimates on stable frames");
    assert.equal(m.view.metrics, metrics);
    assert.equal(m.view.rows, rows);
    assertVisibleBasis(m, 28);
    assert.equal(m.view.metrics, metrics);
    assert.ok(categories() <= 11 * m.view.viewport, "stable paints must not rescan sources");
  }
  paint(m);
  m.view.handleInput("\r");
  paint(m);
  assert.equal(m.view.detail.id, cursor);
  m.data = { ...m.data, allocation: "unattributed", usage: data.usage };
  paint(m);
  assert.equal(m.view.detail.id, cursor);
});

test("snapshot failures redact errors; only the close glyph cell closes once; dispose is inert", () => {
  const failed = mount({ failSnapshot: true });
  assert.match(text(failed), /Context is unavailable\./);
  assert.doesNotMatch(text(failed), /SECRET ERROR/);
  const m = mount();
  paint(m);
  for (const [x, y] of [
    [91, 0],
    [93, 0],
    [94, 0],
    [95, 0],
    [92, 1],
  ]) {
    assert.equal(click(m, x, y), undefined, "neighboring cells do not close");
    assert.equal(m.closes, 0);
  }
  assert.deepEqual(click(m, 92, 0), { handled: true });
  assert.equal(m.closes, 1);
  const renders = m.renders;
  m.view.dispose();
  m.view.dispose();
  m.view.invalidate();
  m.view.handleInput("\t");
  m.view.handleInput("\x1b");
  click(m, 92, 0);
  assert.equal(m.closes, 1);
  assert.equal(m.renders, renders);
  assert.deepEqual(m.view.render(96), []);
});
