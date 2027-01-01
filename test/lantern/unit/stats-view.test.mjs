// Stats-view UI regressions against the installed Pi TUI; no session or network calls.
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { standaloneStatsHost } from "../../support/stats-view.mjs";

const root = resolve(import.meta.dirname, "../../..");
const piExecutable = join(root, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js");
const require = createRequire(realpathSync(piExecutable));
const { createJiti } = require("jiti");
const jiti = createJiti(import.meta.url, {
  alias: { "@earendil-works/pi-tui": require.resolve("@earendil-works/pi-tui") },
});
const { StatsView, statsSummary, statsTitle } = await jiti.import(
  join(root, "packages/lantern/stats-view.ts"),
);
const { SessionStats } = await jiti.import(join(root, "packages/lantern/session-stats.ts"));
const { SourceStats } = await jiti.import(join(root, "packages/lantern/source-stats.ts"));
const { visibleWidth } = await import(require.resolve("@earendil-works/pi-tui"));

const plain = (line) => stripVTControlCharacters(line);
const styledTheme = (seen = []) => ({
  fg(color, text) {
    seen.push({ color, text });
    return `\x1b[38;5;39m${text}\x1b[0m`;
  },
  bold: (text) => `\x1b[1m${text}\x1b[0m`,
  bg: (_color, text) => `\x1b[48;5;237m${text}\x1b[0m`,
});
const plainTheme = { fg: (_color, text) => text, bold: (text) => text, bg: (_color, text) => text };

function model(name, overrides = {}) {
  return {
    model: name,
    requests: 2,
    errors: 0,
    outputTokens: 1200,
    cost: 0.012,
    llmMs: 12000,
    ttftMs: 800,
    ttftSamples: 2,
    tps: 10,
    partial: false,
    ...overrides,
  };
}

function tool(name, overrides = {}) {
  return { tool: name, calls: 2, errors: 0, totalMs: 800, maxMs: 500, ...overrides };
}

function snapshot(overrides = {}) {
  return {
    elapsedMs: 180000,
    busyMs: 60000,
    idleMs: 120000,
    llmMs: 30000,
    toolMs: 18000,
    approvalMs: 2000,
    activeRequests: 1,
    activeTools: 2,
    pendingApprovals: 0,
    health: "busy",
    observedActivity: true,
    partial: false,
    lastActivityMs: 4000,
    lastTtftMs: 250,
    lastTextMs: 200,
    lastTps: 12.5,
    models: [model("gpt-测试")],
    tools: [tool("read")],
    ...overrides,
  };
}

function sourceStats(overrides = {}) {
  return {
    connections: 1,
    attached: 1,
    activeRuns: 0,
    busyMs: 0,
    observedActivity: true,
    llmMs: 0,
    toolMs: 0,
    activeRequests: 0,
    activeTools: 0,
    health: "idle",
    partial: false,
    models: [],
    tools: [],
    recentErrors: [],
    ...overrides,
  };
}

function mount({ rows = 24, data = snapshot(), theme = plainTheme } = {}) {
  let renders = 0;
  let closes = 0;
  let reads = 0;
  const tui = {
    terminal: { rows },
    requestRender: () => {
      renders++;
    },
  };
  const view = new StatsView({
    ...standaloneStatsHost(tui),
    theme,
    snapshot: () => {
      reads++;
      return data;
    },
    close: () => {
      closes++;
    },
  });
  return {
    view,
    tui,
    get data() {
      return data;
    },
    set data(value) {
      data = value;
    },
    renders: () => renders,
    closes: () => closes,
    reads: () => reads,
  };
}

function paint(mounted, width) {
  const lines = mounted.view.render(width);
  for (const line of lines)
    assert.equal(visibleWidth(line), width, `line does not fill ${width}: ${plain(line)}`);
  return lines;
}

function tabLine(mounted, width = 100) {
  return plain(paint(mounted, width)[0] ?? "");
}

/** The notes page of the open view; Esc returns to its tables. */
function notesOf(mounted, width) {
  const page = () => paint(mounted, width).map(plain).slice(1, -1);
  page(); // Only a painted view has notes.
  mounted.view.handleInput("n");
  const lines = page();
  for (let before = lines; ;) {
    mounted.view.handleInput("\x1b[B");
    const next = page();
    if (next.join() === before.join()) break;
    lines.push(next.at(-1));
    before = next;
  }
  mounted.view.handleInput("\x1b");
  return lines;
}

/** A page as running text, without its frame or line breaks. */
const prose = (lines) =>
  lines
    .map((line) => line.replace(/^│|[│┃]$/gu, "").trim())
    .join(" ")
    .replace(/ +/gu, " ");

function click(view, x, y, width = 100) {
  return view.handleMouse({ type: "click", button: "left", x, y, width, height: 30 });
}

/** The cell where the last painted row with `label` shows it. */
function find(mounted, label, width) {
  const lines = paint(mounted, width).map(plain);
  const y = lines.findLastIndex((line) => line.includes(label));
  assert(y >= 0, `${label} is painted:\n${lines.join("\n")}`);
  return [lines[y].indexOf(label), y];
}

test("Stats rejects a click from a different overlay width until repaint", (t) => {
  const mounted = mount();
  t.after(() => mounted.view.dispose());
  const [x, y] = find(mounted, "notes", 100);
  click(mounted.view, x, y, 99);
  click(mounted.view, x, y, 100);
  assert.doesNotMatch(plain(paint(mounted, 100)[1]), /Notes/);
  click(mounted.view, x, y, 100);
  assert.match(plain(paint(mounted, 100)[1]), /Notes/);
});

for (const rows of [16, 20, 24])
  test(`a refresh under a held button never clicks what moved there (rows=${rows})`, () => {
    for (let width = 50; width <= 100; width += 5)
      for (let cell = 0; cell < 5; cell++) {
        const quiet = snapshot({ models: [model("a")] });
        const busy = snapshot({
          models: [model("a")],
          recentErrors: Array.from({ length: 3 }, (_, atMs) => ({
            atMs,
            model: "a",
            message: "x",
          })),
        });
        const held = mount({ rows, data: quiet });
        const [x, y] = find(held, "notes", width);
        const send = (type) =>
          held.view.handleMouse({ type, button: "left", x: x + cell, y, width, height: 30 });
        send("press");
        held.data = busy;
        const after = paint(held, width).map(plain);
        send("release");
        send("click");
        const now = paint(held, width).map(plain);
        if ((after[y] ?? "").slice(x, x + 5) === "notes")
          assert.match(now[1], /Notes/, "the same hint in the same place still acts");
        else assert.deepEqual(now, after, `${width}:${cell}: ${after[y]}`);
        assert.equal(held.closes(), 0);
      }
  });

for (const back of ["\x1b", "n", "2"])
  test(`leaving the notes keeps the place before the next paint (${JSON.stringify(back)})`, () => {
    const models = Array.from({ length: 20 }, (_, index) => model(`m${index}`));
    const mounted = mount({ rows: 14, data: snapshot({ models }) });
    paint(mounted, 120);
    mounted.view.handleInput("2");
    paint(mounted, 120);
    mounted.view.handleInput("\x1b[F");
    const end = paint(mounted, 120).map(plain);
    assert.match(end.join("\n"), /m19/);
    mounted.view.handleInput("n");
    assert.match(paint(mounted, 120).map(plain).join("\n"), /Notes/);
    // The tables come back, or the open notes stay: nothing scrolls by the other's length.
    mounted.view.handleInput(back);
    for (const key of ["j", "\x1b[F", "\x1b[6~"]) mounted.view.handleInput(key);
    mounted.view.handleMouse({ type: "wheel", wheelDelta: 3, width: 120 });
    if (back === "n") mounted.view.handleInput("\x1b");
    assert.deepEqual(paint(mounted, 120).map(plain), end);
  });

test("Esc is clicked as its key at any height, one layer at a time", () => {
  for (const rows of [4, 5, 6, 7, 8, 24]) {
    const mounted = mount({ rows });
    const [x, y] = find(mounted, "Esc close", 80);
    click(mounted.view, x + 1, y, 80);
    assert.equal(mounted.closes(), 1, `${rows} rows`);
  }
  const mounted = mount();
  paint(mounted, 80);
  mounted.view.handleInput("n");
  const [x, y] = find(mounted, "Esc back", 80);
  const twice = (clickCount) =>
    mounted.view.handleMouse({
      type: "click",
      button: "left",
      x,
      y,
      width: 80,
      height: 30,
      clickCount,
    });
  twice(1);
  paint(mounted, 80);
  twice(2);
  assert.equal(mounted.closes(), 0);
  assert.match(paint(mounted, 80).map(plain).join("\n"), /Esc close/, "the tables stay open");
});

test("frame is ANSI/unicode-safe, bounded by the terminal and hidden below its minimum", () => {
  const colors = [];
  const mounted = mount({ rows: 24, theme: styledTheme(colors) });
  for (const width of [1, 2, 8, 9, 12, 40, 100]) {
    const lines = paint(mounted, width);
    assert(lines.length <= Math.floor(mounted.tui.terminal.rows * 0.75));
  }
  mounted.view.handleInput("2");
  const wide = paint(mounted, 100).map(plain);
  assert(wide[0].startsWith("╭") && wide.at(-1).endsWith("╯"));
  assert(
    wide.some((line) => line.includes("gpt-测试")),
    "wide Unicode labels stay visible",
  );
  assert(colors.some(({ color }) => color === "accent"));

  for (const rows of [0, 1, 2, 3, 6, 8]) {
    const tiny = mount({ rows, theme: styledTheme() });
    const lines = paint(tiny, 40);
    if (rows < 4) assert.deepEqual(lines, []);
    else assert(lines.length <= Math.max(4, Math.floor(rows * 0.75)));
  }
});

test("a leading emoji modifier stays inside a styled name without displacing the right edge", (t) => {
  const data = snapshot({
    models: [model("🏼model"), model("👍🏼model")],
    tools: [tool("🏼tool"), tool("👍🏼tool")],
  });
  const mounted = mount({ theme: styledTheme(), data });
  t.after(() => mounted.view.dispose());
  for (const [key, name] of [
    ["2", "model"],
    ["3", "tool"],
  ]) {
    mounted.view.handleInput(key);
    for (const width of [40, 96]) {
      const rows = paint(mounted, width)
        .map(plain)
        .filter((line) => line.includes(name));
      assert.equal(rows.length, 2);
      for (const line of rows) assert.match(line, /[│┃]$/u);
      assert.ok(rows[0].includes(`🏼${name}`));
      assert.ok(rows[1].includes(`👍🏼${name}`));
    }
  }
});

test("the overview's notes declare its scope, overlap and unknown-versus-zero legend", () => {
  const mounted = mount({
    rows: 30,
    data: snapshot({ health: "idle", privateOutput: "top-secret output" }),
  });
  const view = paint(mounted, 120).map(plain).join("\n");
  assert.match(view, /Stats · main session · Overview/);
  assert.doesNotMatch(view, /sources|Open connections|Active runs/i);
  assert.match(view, /Output tok\/s +12\.5 /);
  const notes = prose(notesOf(mounted, 120));
  assert.match(notes, /compaction, cache warming and hidden retries are not counted\./);
  assert.match(notes, /LLM and tool sums overlap; they do not add up to wall time\./);
  assert.match(notes, /\? was not reported, 0 is an observed zero and — does not apply\./);
  assert.match(notes, /Latency starts with the SDK turn, so it includes preflight\./);
  assert(
    !(view + notes).includes("top-secret output"),
    "the view only renders the stats contract, never output bodies",
  );
});

test("overview tables share a band when they fit and stack when they do not", () => {
  const mounted = mount({
    rows: 40,
    data: snapshot({
      sources: sourceStats({ activeRuns: 1, busyMs: 1000, llmMs: 500, toolMs: 100 }),
    }),
  });
  const wide = paint(mounted, 140).map(plain);
  const header = wide.find((line) => /Time +Main +Attached sources/.test(line));
  assert(header?.includes("Now") && header.includes("Last main request"), wide.join("\n"));
  assert(
    wide.some((line) => /Busy +1m00s +1\.0s +Open connections +— +1 +TTFT +250ms/.test(line)),
    wide.join("\n"),
  );
  const stacked = paint(mounted, 50).map(plain);
  const at = (pattern) => stacked.findIndex((line) => pattern.test(line));
  assert(
    at(/Time +Main +Attached sources/) >= 0 &&
      at(/Now +Main +Attached sources/) > at(/Approval wait/),
    stacked.join("\n"),
  );
  mounted.view.handleInput("\x1b[F");
  const tail = paint(mounted, 50).map(plain).join("\n");
  assert.match(tail, /Last event[\s\S]*Last main request +Main/);
  mounted.view.handleInput("\x1b[H");

  const narrow = paint(mounted, 40).map(plain).join("\n");
  assert.match(narrow, /Now +Main +Sources +[│┃]/, narrow);
  assert.match(narrow, /Open connections +— +1 +[│┃]/, narrow);
  assert.match(narrow, /Approvals pending +0 +— +[│┃]/, narrow);
});

test("health uses neutral idle and semantic busy/waiting/error colors without thresholds", () => {
  for (const [health, phrase, expected] of [
    ["unknown", "○ no activity yet", "dim"],
    ["idle", "○ idle", "dim"],
    ["busy", "● busy", "accent"],
    ["waiting", "? waiting", "warning"],
    ["error", "✗ error", "error"],
  ]) {
    const calls = [];
    const mounted = mount({ data: snapshot({ health }), theme: styledTheme(calls) });
    const lines = paint(mounted, 100);
    const healthCalls = calls.filter(({ text }) => text === phrase);
    assert.deepEqual(
      healthCalls,
      [{ color: expected, text: phrase }],
      `${health}: inspect the health phrase itself, not colors used by unrelated chrome`,
    );
    const status = lines.find((line) => plain(line).includes("open 3m"));
    assert(
      status?.includes(`\x1b[38;5;39m${phrase}\x1b[0m`),
      "the styled health phrase is actually painted beside the tabs",
    );
    assert(
      !healthCalls.some(({ color }) => color === "success"),
      "activity is not a fabricated green score",
    );
  }
});

test("1/2/3, Tab/Shift+Tab and pointer tabs select all views", () => {
  const underline = (text) => `[${text}]`;
  const mounted = mount({ theme: { ...plainTheme, underline } });
  tabLine(mounted);
  mounted.view.handleInput("2");
  assert.match(tabLine(mounted), /\[Models\]/);
  mounted.view.handleInput("3");
  assert.match(tabLine(mounted), /\[Tools\]/);
  mounted.view.handleInput("1");
  assert.match(tabLine(mounted), /\[Overview\]/);
  mounted.view.handleInput("\t");
  assert.match(tabLine(mounted), /\[Models\]/);
  mounted.view.handleInput("\x1b[Z");
  assert.match(tabLine(mounted), /\[Overview\]/);

  const tabs = tabLine(mounted);
  // The test's brackets around the selected name are not in the view's own cells.
  const toolsX = tabs.indexOf("Tools") - "[]".length;
  assert(toolsX >= 0, tabs);
  assert.deepEqual(click(mounted.view, toolsX, 0), { handled: true });
  assert.match(tabLine(mounted), /\[Tools\]/);
});

test("arrows, pages, Home/End and wheel stay within the current tab's scroll bounds across refresh", () => {
  const manyModels = Array.from({ length: 40 }, (_, index) => model(`model-${index}`));
  const mounted = mount({ rows: 24, data: snapshot({ models: manyModels }) });
  mounted.view.handleInput("2");
  paint(mounted, 100);
  mounted.view.handleInput("\x1b[F");
  let rendered = paint(mounted, 100).map(plain).join("\n");
  assert(rendered.includes("model-39"), rendered);
  mounted.view.handleInput("\x1b[5~");
  const before = paint(mounted, 100).map(plain);
  assert(
    !before.join("\n").includes("model-39") && !before.join("\n").includes("model-0 "),
    before.join("\n"),
  );
  mounted.data = snapshot({ models: manyModels, lastTps: 99 });
  assert.deepEqual(
    paint(mounted, 100).map(plain),
    before,
    "refresh keeps the reader's scroll position instead of resetting it",
  );
  mounted.view.handleInput("\x1b[H");
  rendered = paint(mounted, 100).map(plain).join("\n");
  assert(rendered.includes("model-0"), rendered);
  mounted.view.handleMouse({ type: "wheel", wheelDelta: 100, x: 2, y: 4, width: 100, height: 24 });
  rendered = paint(mounted, 100).map(plain).join("\n");
  assert(rendered.includes("model-39"), "wheel clamps at the end");
  mounted.view.handleInput("\x1b[B");
  mounted.view.handleInput("\x1b[6~");
  assert.equal(
    mounted.view.handleMouse({
      type: "wheel",
      wheelDelta: -100,
      x: 2,
      y: 4,
      width: 100,
      height: 24,
    })?.handled,
    true,
  );
  mounted.view.handleInput("\x1b[H");
  assert(paint(mounted, 100).map(plain).join("\n").includes("model-0"));
});

test("TTFT marks a subset of requests even when all usage and prices were reported", () => {
  let now = 0;
  const stats = new SessionStats(() => now);
  stats.startActivity();
  for (const output of ["first", ""]) {
    stats.requestStart("demo", "fixture");
    now += 100;
    stats.delta("text_delta", output);
    stats.messageEnd({
      role: "assistant",
      stopReason: "stop",
      usage: { output: 1, cost: { total: 0 } },
    });
  }
  const data = stats.snapshot();
  assert.equal(data.partial, false);
  assert.equal(data.models[0].ttftSamples, 1);
  const mounted = mount({ data });
  mounted.view.handleInput("2");
  assert.match(paint(mounted, 100).join("\n"), /fixture\/demo +2 +0 +200ms +≈100ms +10\.0 /u);
  assert.match(prose(notesOf(mounted, 100)), /≈ means only some requests contributed/u);
  mounted.view.dispose();
});

test("Models distinguishes tok/s coverage even when total output and duration match", () => {
  let now = 0;
  const stats = new SessionStats(() => now);
  stats.startActivity();
  const request = (name, duration, output, cost = 0) => {
    stats.requestStart(name, "fixture");
    now += duration;
    stats.messageEnd({
      role: "assistant",
      stopReason: "stop",
      usage: { output, cost: { total: cost } },
    });
  };
  // Both models report 10 tokens in 1s. The untimed 2 count toward Out only;
  // the 800ms with reported zero count toward the rate's denominator.
  request("subset", 200, 8);
  request("subset", 800, 0);
  request("subset", 0, 2);
  request("full", 100, 10);
  request("full", 400, 0);
  request("full", 500, 0);
  assert.equal(stats.snapshot().partial, false, "zero-duration turns still report usage");
  request("zero", 100, 0);
  request("zero", 100, undefined);
  request("no-time", 0, 3);
  request("no-cost", 100, 1, null);
  const mounted = mount({ data: stats.snapshot() });
  mounted.view.handleInput("2");
  const rows = paint(mounted, 120).join("\n");
  assert.match(rows, /subset +3 +0 +1\.0s +— +≈8\.00 +10 /u);
  assert.match(rows, /full +3 +0 +1\.0s +— +10\.0 +10 /u);
  assert.match(rows, /zero ! +2 +0 +200ms +— +≈0\.00 /u);
  assert.match(rows, /no-time +1 +0 +0ms +— +\? /u);
  assert.match(rows, /no-cost ! +1 +0 +100ms +— +10\.0 /u);
  mounted.view.dispose();
});

test("the Models tab labels the reported subtotal when one request has no price", () => {
  const stats = new SessionStats(() => 0);
  stats.startActivity();
  for (const usage of [{ output: 1, cost: { total: 0.0004 } }, { output: 1 }]) {
    stats.requestStart("demo-model", "fixture");
    stats.messageEnd({ role: "assistant", stopReason: "stop", usage });
  }
  const mounted = mount({ data: stats.snapshot() });
  mounted.view.handleInput("2");
  for (const [width, header] of [
    [100, "Reported cost"],
    [58, " Cost "],
  ]) {
    const rendered = paint(mounted, width).map(plain).join("\n");
    assert.match(rendered, /demo-model ! +2 +[^\n]*<\$0\.001 /);
    assert.ok(rendered.includes(header), rendered);
  }
});

test("models mark real zero, missing reports and partial figures distinctly, and sanitize labels", () => {
  const escapedModel = "evil\x1b[31m-red\nmodel";
  const escapedTool = "tool\x1b]8;;https://example.invalid\x07-name\rnext";
  const mounted = mount({
    data: snapshot({
      models: [
        model(escapedModel, {
          requests: 0,
          errors: 0,
          outputTokens: 0,
          cost: 0,
          llmMs: 0,
          ttftMs: 0,
          ttftSamples: 0,
          tps: 0,
          partial: true,
        }),
        model("missing", {
          outputTokens: undefined,
          cost: undefined,
          ttftMs: 800,
          ttftSamples: 2,
          tps: undefined,
        }),
        model("same-model", { provider: "provider-a", cost: 0.0004 }),
        model("same-model", { provider: "provider-b" }),
      ],
      tools: [tool(escapedTool)],
    }),
  });
  mounted.view.handleInput("2");
  const modelLines = paint(mounted, 140).map(plain);
  const rendered = modelLines.join("\n");
  assert.match(rendered, /Model +Req +Err +LLM Σ +TTFT +tok\/s +Out +Reported cost/);
  // Partial marks the row; zero stays a figure; no samples means no mean.
  assert.match(rendered, /evil-red model ! +0 +0 +0ms +— +0\.00 +0 +\$0\.000 /);
  assert.match(
    rendered,
    /missing +2 +0 +12s +800ms +\? +\? +\? /,
    "ttftMs is already the reported mean",
  );
  assert(
    modelLines.every(
      (line) => !line.includes("\x1b") && !line.includes("\n") && !line.includes("\r"),
    ),
    `control sequence escaped into view: ${JSON.stringify(modelLines)}`,
  );
  assert.match(rendered, /provider-a\/same-model[^\n]*<\$0\.001 /);
  assert(rendered.includes("provider-b/same-model"));

  mounted.view.handleInput("3");
  const tools = paint(mounted, 140).map(plain).join("\n");
  assert.match(tools, /Tool +Calls +Err +Σ time +Avg +Max/);
  assert.match(tools, /tool-name next +2 +0 +800ms +400ms +500ms /, tools);
});

test("narrow tables drop provider prefixes on every row, then optional columns, never the key figure", () => {
  const mounted = mount({
    rows: 40,
    data: snapshot({
      models: [
        model("long-model-name", { provider: "some-provider" }),
        model("m", { provider: "p" }),
      ],
      tools: [tool("read")],
    }),
  });
  mounted.view.handleInput("2");
  const roomy = paint(mounted, 120).map(plain).join("\n");
  assert(roomy.includes("some-provider/long-model-name") && roomy.includes("p/m "), roomy);
  const tight = paint(mounted, 50).map(plain).join("\n");
  assert(
    !tight.includes("some-provider/") && !tight.includes("p/m"),
    "a prefix on only some rows would read as a difference",
  );
  assert.match(tight, /Model +.*TTFT/);
  assert.doesNotMatch(tight, / Out /, "output tokens give way before latency");
  mounted.view.handleInput("3");
  assert.match(paint(mounted, 24).map(plain).join("\n"), /Σ time/);
});

test("a compact cost header keeps both prices beside their provider-qualified models", () => {
  const mounted = mount({
    data: snapshot({
      models: [
        model("demo", { provider: "provider-a", cost: 0.012 }),
        model("demo", { provider: "provider-b", cost: 0.034 }),
      ],
    }),
  });
  mounted.view.handleInput("2");
  const text = paint(mounted, 64).map(plain).join("\n");
  assert.match(text, /provider-a\/demo +[^\n]*\$0\.012 /);
  assert.match(text, /provider-b\/demo +[^\n]*\$0\.034 /);
  assert.match(text, /tok\/s +Cost /);
  assert.doesNotMatch(text, /Reported cost/);
});

test("same model ids from different providers keep their prefixes; optional columns give way first", () => {
  const mounted = mount({
    rows: 40,
    data: snapshot({
      models: [
        model("same-model", { provider: "provider-a" }),
        model("same-model", { provider: "provider-b" }),
        model("other", { provider: "provider-a" }),
      ],
    }),
  });
  mounted.view.handleInput("2");
  for (const width of [64, 50, 40]) {
    const text = paint(mounted, width).map(plain).join("\n");
    assert.match(text, /provider-a\/same-model /, text);
    assert.match(text, /provider-b\/same-model /, text);
    assert.match(text, /provider-a\/other /, "all rows or none");
    assert.match(text, /TTFT/, "the key figure stays");
  }
  const tight = paint(mounted, 40).map(plain).join("\n");
  assert.doesNotMatch(tight, / Out | Reported cost |\$/, tight);
});

test("regular Stats explains running calls and incomplete observations without inventing time", () => {
  let now = 0;
  const stats = new SessionStats(() => now);
  stats.startActivity();
  stats.toolStart("active", "read");
  now = 9000;
  const summary = statsSummary(stats.snapshot()).join("\n");
  assert.match(summary, /Busy +9\.0s/u);
  assert.match(summary, /Tools Σ +0ms/u);
  assert.match(summary, /Tools Σ excludes running calls/u);
  assert.doesNotMatch(summary, /Some observations are incomplete/u);
});

test("running tools do not hide missing model data in the summary or Notes", () => {
  const stats = new SessionStats(() => 0);
  stats.startActivity();
  stats.requestStart("demo", "fixture");
  stats.messageEnd({ role: "assistant", stopReason: "toolUse" });
  stats.toolStart("active", "read");
  const mounted = mount({ data: stats.snapshot() });
  const texts = [statsSummary(mounted.data).join("\n"), prose(notesOf(mounted, 120))];
  mounted.view.handleInput("3");
  texts.push(prose(notesOf(mounted, 120)));
  mounted.view.dispose();
  for (const text of texts) {
    assert.match(text, /Tools Σ excludes running calls/u);
    assert.match(text, /Some observations are incomplete/u);
  }
});

test("Now qualifies the count and age when an older tool call went untracked", () => {
  let now = 0;
  const stats = new SessionStats(() => now);
  stats.startActivity();
  stats.toolStart("x".repeat(513), "read");
  now = 60000;
  stats.toolStart("younger", "bash");
  now += 4000;
  const data = stats.snapshot();
  assert.equal(data.toolTrackingPartial, true);
  const [summary, dashboard] = overviewTexts(mount({ rows: 40, data }));
  for (const text of [summary, dashboard]) assert.match(text, /Some tool calls were not tracked/);
  assert.match(dashboard, /Tracked tool calls +1 /);
  assert.match(dashboard, /Oldest tracked call +4s /);
});

test("Models explains why source and Cost labels can differ, even at narrow widths", () => {
  const mounted = mount({ rows: 40 });
  mounted.view.handleInput("2");
  for (const sources of [undefined, sourceStats()]) {
    mounted.data = snapshot({ sources });
    assert.doesNotMatch(prose(paint(mounted, 96).map(plain)), /requested model/);
    assert.doesNotMatch(prose(notesOf(mounted, 96)), /requested model/);
  }
  mounted.data = snapshot({ sources: sourceStats({ models: [model("configured")] }) });
  for (const width of [96, 40]) {
    const text = prose(paint(mounted, width).map(plain));
    assert.match(text, /Sources may show the requested model\./);
    assert.match(text, /Cost panel may show the model that answered\./);
  }
  const models = Array.from({ length: 18 }, (_, i) => model(`route-${i}`));
  mounted.data = snapshot({ sources: sourceStats({ models }) });
  assert.doesNotMatch(prose(paint(mounted, 96).map(plain)), /requested model/);
  assert.match(prose(notesOf(mounted, 96)), /requested model.*Cost panel.*model that answered/);
});

test("main and source metrics stay separate even for identical model/tool names", () => {
  const mounted = mount({
    rows: 40,
    data: snapshot({
      elapsedMs: 1000,
      busyMs: 500,
      idleMs: 500,
      longestActiveToolMs: 65000,
      models: [model("same", { provider: "p", outputTokens: 10 })],
      tools: [tool("read")],
      sources: sourceStats({
        connections: 3,
        attached: 2,
        activeRuns: 1,
        busyMs: 3000,
        llmMs: 2000,
        toolMs: 800,
        activeRequests: 2,
        activeTools: 1,
        longestActiveToolMs: 4000,
        health: "busy",
        models: [model("same", { provider: "p", outputTokens: 90 })],
        tools: [tool("read", { calls: 9 })],
      }),
    }),
  });
  let lines = paint(mounted, 140).map(plain);
  let text = lines.join("\n");
  assert.match(lines[0], /Stats · main session \+ sources · Overview/);
  assert.match(text, /Busy +500ms +3\.0s/);
  assert.match(text, /Idle +500ms +— /, "source busy is a sum, so it has no idle counterpart");
  assert.match(text, /Open connections +— +2 +/);
  assert.match(text, /Active runs +— +1 +/);
  assert.match(text, /Oldest tracked call +1m05s +4s /, "running calls' age is apart from Tools Σ");
  const notes = prose(notesOf(mounted, 140));
  assert.match(notes, /Total connections: 3\. Reconnecting the same source ID counts again\./);
  assert.match(notes, /Approval wait counts dialogs in the main session only\./);
  assert.doesNotMatch(text, /Agents running|\bworkers?\b|resident|release/i);
  const order = (...patterns) =>
    patterns.map((pattern) => lines.findIndex((line) => pattern.test(line)));
  mounted.view.handleInput("2");
  lines = paint(mounted, 140).map(plain);
  const [main, mainRow, sources, sourceRow] = order(
    /│ Main /,
    /p\/same .* 10 /,
    /│ Attached sources /,
    /p\/same .* 90 /,
  );
  assert(main >= 0 && main < mainRow && mainRow < sources && sources < sourceRow, lines.join("\n"));
  mounted.view.handleInput("3");
  lines = paint(mounted, 140).map(plain);
  const [toolMain, mainRead, toolSources, sourceRead] = order(
    /│ Main /,
    /read +2 /,
    /│ Attached sources /,
    /read +9 /,
  );
  assert(
    toolMain >= 0 && toolMain < mainRead && mainRead < toolSources && toolSources < sourceRead,
    lines.join("\n"),
  );
});

test("the footer is inlaid in the bottom edge and names only keys that do something", () => {
  const mounted = mount({ rows: 40 });
  let bottom = plain(paint(mounted, 100).at(-1));
  assert.match(bottom, /^╰─ Tab view · notes · Esc close ─+╯$/);
  const many = mount({
    rows: 24,
    data: snapshot({ models: Array.from({ length: 40 }, (_, index) => model(`model-${index}`)) }),
  });
  many.view.handleInput("2");
  bottom = plain(paint(many, 100).at(-1));
  assert.match(bottom, /^╰─ ↑↓ scroll · Tab view · notes · Esc close ─+╯$/);
  // The frame beside the rows says where they are, and Esc outlives every hint.
  assert.equal(
    paint(many, 100)
      .map(plain)
      .filter((line) => line.endsWith("┃")).length,
    6,
  );
  assert.match(plain(paint(many, 40).at(-1)), /^╰─ ↑↓ · Tab view · notes · Esc close ─+╯$/);
  assert.match(plain(paint(many, 20).at(-1)), /^╰─ Esc close ─+╯$/);
  assert.match(plain(paint(many, 12).at(-1)), /^╰─ Esc ─+╯$/);
  for (const width of [8, 12, 30, 60]) assert.equal(visibleWidth(paint(many, width).at(-1)), width);
});

test("a full Stats viewport does not read unrelated tables to measure them", (t) => {
  const reads = new Set();
  const rows = (field, make) =>
    Array.from({ length: 24 }, (_, i) => ({
      ...make(),
      get [field]() {
        reads.add(field);
        return `${field}-${i}`;
      },
    }));
  const data = {
    ...snapshot(),
    models: rows("model", model),
    tools: rows("tool", tool),
    get recentErrors() {
      reads.add("overview");
      return [];
    },
  };
  const mounted = mount({ rows: 40, data });
  t.after(() => mounted.view.dispose());
  for (const [key, shown] of [
    ["2", "model"],
    ["3", "tool"],
  ]) {
    reads.clear();
    mounted.view.handleInput(key);
    const frame = paint(mounted, 96);
    assert.equal(frame.length, 18);
    assert.ok(frame.some((line) => line.includes(`${shown}-0`)));
    assert.deepEqual([...reads], [shown]);
  }
  mounted.tui.terminal.rows = 8;
  for (const key of ["1", "n"]) {
    reads.clear();
    mounted.view.handleInput(key);
    const frame = paint(mounted, 96);
    assert.equal(frame.length, 6);
    assert.match(plain(frame[1]), key === "1" ? /Time/u : /Notes/u);
    assert.deepEqual([...reads], ["overview"]);
  }
});

test("Stats hugs short tables and keeps the dock width stable without polling the snapshot", () => {
  const mounted = mount({ rows: 60 });
  const heights = ["1", "2", "3"].map((key) => {
    mounted.view.handleInput(key);
    return paint(mounted, 100).length;
  });
  assert.equal(new Set(heights).size, 1, `tabs share one height: ${heights}`);
  assert(heights[0] < Math.floor(60 * 0.75), "short content is not padded out to the height cap");

  const reads = mounted.reads();
  assert.equal(mounted.view.preferredWidth(300), 96);
  assert.equal(mounted.view.preferredWidth(70), 70);
  mounted.data = snapshot({ models: [model(`long-${"x".repeat(150)}`, { provider: "provider" })] });
  assert.equal(mounted.view.preferredWidth(300), 96, "a long name cannot widen sibling docks");
  assert.equal(mounted.reads(), reads, "layout probes do not build the dashboard");
});

test("clamped widths keep full numeric cells or drop the column, including error ages", () => {
  const data = snapshot({
    models: [model("m", { partial: true, ttftMs: 987, ttftSamples: 1 })],
    tools: [tool("read", { partial: true, totalMs: 876, timedCalls: 1 })],
    sources: sourceStats({ toolMs: 765 }),
    recentErrors: [{ sourceId: "a-very-long-name", ageMs: 54000, message: "error" }],
  });
  const mounted = mount({ rows: 60, data });
  for (const [tab, expected] of [
    ["1", "765ms"],
    ["2", "≈987ms"],
    ["3", "≥876ms"],
  ]) {
    mounted.view.handleInput(tab);
    for (let width = 3; width <= 46; width++) {
      const lines = paint(mounted, width).map(plain).join("\n");
      assert.doesNotMatch(lines, /[≈≥\d][\d.mhs ]*…/u, `${tab}:${width}\n${lines}`);
      if (width === 46) assert.ok(lines.includes(expected), lines);
    }
  }
  mounted.view.dispose();
});

test("recent errors say where, when, which model and what failed, newest first", () => {
  const long =
    "429 Rate limit reached for requests. Limit: 60 requests per minute. Please retry after 20 seconds, then try again.";
  const data = snapshot({
    health: "error",
    recentErrors: [
      { ageMs: 754000, provider: "anthropic", model: "opus", message: "overloaded", cleared: true },
    ],
    sources: sourceStats({
      health: "error",
      recentErrors: [
        {
          ageMs: 12000,
          sourceId: "a7\x1b[31m",
          provider: "zai",
          model: "glm",
          message: long,
          cleared: false,
        },
        {
          ageMs: 30000,
          sourceId: "b2",
          message: "Run failed without a provider error",
          cleared: false,
        },
      ],
    }),
  });
  const lines = paint(mount({ rows: 60, data }), 140).map(plain);
  const text = lines.join("\n");
  assert.match(text, /Recent errors +When +Model +Message/);
  const row = (pattern) => lines.findIndex((line) => pattern.test(line));
  const a7 = row(/! a7 +12s ago +zai\/glm +429 Rate limit/);
  assert(a7 >= 0, text);
  assert.match(lines[a7 + 1], /^│ +\S/, "a long message wraps under its own column");
  assert(
    a7 < row(/! b2 +30s ago +\? +Run failed/) &&
      row(/! b2/) < row(/│ {5}main +12m ago +anthropic\/opus +overloaded/),
    "newest first, whatever the source",
  );
  assert.match(
    prose(notesOf(mount({ rows: 60, data }), 140)),
    /! marks an active warning\. A cleared one stays in the list without it; clearing does not confirm result delivery\./,
  );

  const scrolled = mount({ rows: 60, data });
  paint(scrolled, 60);
  scrolled.view.handleInput("\x1b[F");
  const narrow = paint(scrolled, 60).map(plain).join("\n");
  assert.match(
    narrow,
    /Recent errors +When +Message/,
    "the model gives way before the message does",
  );
  assert.doesNotMatch(narrow, /zai\/glm/);
  const summary = statsSummary(data).join("\n");
  assert.match(summary, /^ {2}! a7 +12s ago +zai\/glm +429 Rate limit/m);
  assert.match(summary, /clearing does not confirm result delivery\./);
  // Regular-mode Pi has no notes page, so the report says itself what it leaves out.
  assert.match(summary, /^LLM and tool sums overlap; they do not add up to wall time\.$/m);
  assert.match(summary, /^Earlier history, compaction, .+ are not counted\.$/m);
  assert.doesNotMatch(
    paint(mount({ rows: 60 }), 140)
      .map(plain)
      .join("\n"),
    /Recent errors/,
    "no errors, no table",
  );
});

function failedSource(sources, id, errorMessage) {
  const sink = sources.attach(id);
  sink.beginRun();
  if (errorMessage) sink.messageEnd({ role: "assistant", stopReason: "error", errorMessage });
  sink.endRun("error");
  return sink;
}

/** What each Stats surface says, the panel with its notes. */
function overviewTexts(mounted) {
  const tables = paint(mounted, 140).join("\n");
  return [statsSummary(mounted.data).join("\n"), `${tables}\n${notesOf(mounted, 140).join("\n")}`];
}

test("a source warning survives both the source history cap and newer cleared main errors", () => {
  let now = 0;
  const sources = new SourceStats(() => now);
  failedSource(sources, "s0", "still failing");
  for (let i = 1; i <= 5; i++) {
    now += 1000;
    failedSource(sources, `s${i}`).dispose();
  }
  now += 1000; // All five cleared main errors are newer than the retired sources.
  const group = sources.snapshot();
  assert.equal(group.health, "error");
  assert.deepEqual(
    group.recentErrors.map((error) => error.sourceId),
    ["s5", "s4", "s3", "s2", "s0"],
  );
  assert.equal(group.recentErrors.at(-1).cleared, false);
  const data = snapshot({
    health: "error",
    sources: group,
    recentErrors: Array.from({ length: 5 }, (_, ageMs) => ({
      ageMs,
      message: "recovered",
      cleared: true,
    })),
  });
  for (const text of overviewTexts(mount({ rows: 60, data }))) {
    assert.match(text, /! s0 +6s ago +\? +still failing/);
    assert.equal(text.match(/ {4}main +now/g).length, 4);
  }
  sources.clearSettledFailures();
  assert.equal(sources.health, "idle");
  assert(sources.snapshot().recentErrors.every((error) => error.cleared));
  assert.equal(group.recentErrors.at(-1).cleared, false, "previous snapshots stay detached");
});

test("both Stats surfaces disclose active warnings beyond the merged row limit", () => {
  const sources = new SourceStats(() => 0);
  const sinks = Array.from({ length: 7 }, (_, i) => failedSource(sources, `s${i}`));
  const group = sources.snapshot();
  assert.equal(group.recentErrors.length, 5);
  assert.equal(group.hiddenActiveWarnings, 2);
  const data = snapshot({
    sources: group,
    health: "error",
    recentErrors: Array.from({ length: 5 }, () => ({
      ageMs: 0,
      message: "retrying",
      cleared: false,
    })),
  });
  for (const text of overviewTexts(mount({ rows: 60, data }))) {
    assert.equal(text.match(/! s\d/g).length, 4);
    assert.equal(text.match(/! main/g).length, 1);
    assert.match(text, /Active warnings not shown: 3/);
  }
  for (const sink of sinks.slice(1)) sink.dispose();
  const remaining = sources.snapshot();
  assert.equal(remaining.hiddenActiveWarnings, undefined);
  assert.deepEqual(
    remaining.recentErrors.filter((error) => !error.cleared).map((error) => error.sourceId),
    ["s0"],
  );
});

test("ambiguous source calls qualify tool times and errors in regular and fullscreen Stats", () => {
  for (const reuse of [false, true]) {
    const sources = new SourceStats(() => 0);
    const sink = sources.attach("source");
    sink.beginRun();
    sink.startActivity();
    sink.toolStart("shared", "read");
    sink.toolStart("shared", "write");
    sink.toolEnd("shared", true, 42);
    sink.toolEnd("shared", false, 100);
    if (reuse) {
      sink.toolStart("shared", "write");
      sink.toolEnd("shared", true, 13);
      sink.toolStart("shared", "write");
      sink.toolEnd("shared", false, 21);
    }
    sink.settleActivity();
    sink.endRun("success");
    sink.dispose();
    const data = snapshot({ sources: sources.snapshot() });
    const mounted = mount({ rows: 60, data });
    for (const text of overviewTexts(mounted)) {
      assert.match(text, reuse ? /Tools Σ +18s +≥34ms/ : /Tools Σ +18s +\?/);
      assert.match(text, /omit ambiguous calls, including their errors and timing/);
    }
    mounted.view.handleInput("3");
    const tools = paint(mounted, 140).join("\n");
    assert.match(tools, reuse ? /write +2 +1 +34ms +17ms +21ms/ : /No matched source tool calls/);
    assert.match(prose(notesOf(mounted, 140)), /omit ambiguous calls, including their errors/);
    assert.doesNotMatch(tools, /42ms|100ms/);
    mounted.view.dispose();
  }
});

test("the plain summary and dashboard use the same source scope, including detached history", () => {
  const main = snapshot();
  const sourced = snapshot({
    sources: sourceStats({ connections: 2, attached: 0, busyMs: 1000, llmMs: 500, toolMs: 100 }),
  });
  const mounted = mount({ rows: 50, data: main });
  assert.equal(statsTitle(main), "Stats · main session");
  const mainSummary = statsSummary(main).join("\n");
  assert.match(mainSummary, /^● busy · open 3m00s\n\nTime +Main\nBusy +1m00s\nIdle +2m00s\n/);
  assert.doesNotMatch(mainSummary, /sources|Open connections|Active runs/i);
  for (const key of ["1", "2", "3"]) {
    mounted.view.handleInput(key);
    const text = paint(mounted, 120).map(plain).join("\n");
    assert.match(text, /Stats · main session · Overview/);
    assert.doesNotMatch(text, /sources|Open connections|Active runs/i);
  }

  mounted.data = sourced;
  mounted.view.handleInput("1");
  const text = paint(mounted, 120).map(plain).join("\n");
  assert.equal(statsTitle(sourced), "Stats · main session + sources");
  assert.match(text, /Open connections +— +0 +/);
  assert.match(text, /Active runs +— +0 +/);
  const scope = "Total connections: 2. Reconnecting the same source ID counts again.";
  assert(prose(notesOf(mounted, 120)).includes(scope));
  const lines = statsSummary(sourced);
  assert.match(lines[2], /^Time +Main +Attached sources$/);
  assert.match(lines[3], /^Busy +1m00s +1\.0s$/);
  assert.match(lines[4], /^Idle +2m00s +—$/);
  assert(lines.includes(scope));
  assert(lines.every((line) => !line.includes("\x1b")));
  mounted.view.dispose();
});

test("a failed snapshot leaves only Stats before the tabs at short-title widths", (t) => {
  const view = new StatsView({
    ...standaloneStatsHost({ terminal: { rows: 24 }, requestRender() {} }),
    theme: plainTheme,
    snapshot() {
      throw new Error("private detail");
    },
    close() {},
  });
  t.after(() => view.dispose());
  const rows = view.render(32);
  assert.match(rows[0], /Stats · O/u);
  assert.doesNotMatch(rows.join("\n"), /private detail|main|sources/u);
});

test("compact painting does not read a source snapshot just to title an empty viewport", () => {
  const mounted = mount({ rows: 3, data: snapshot({ sources: sourceStats() }) });
  assert.deepEqual(paint(mounted, 40), []);
  mounted.tui.terminal.rows = 40;
  const compact = paint(mounted, 19).map(plain);
  assert.match(compact[0], /^╭─ Stats ─+ ✕ ─╮$/);
  assert.equal(mounted.reads(), 0);
  assert.doesNotMatch(compact.join("\n"), /Models/, "there is no view to switch");
  click(mounted.view, 14, 1, 19);
  const expanded = paint(mounted, 40).map(plain);
  assert.match(expanded[0], /Stats · main \+ sources · O/);
  assert.match(expanded[1], /^│ Time /, "a click on the message chose no view");
  assert.equal(mounted.reads(), 1);
  click(mounted.view, expanded[0].indexOf("✕"), 0, 40);
  assert.equal(mounted.closes(), 1);
});

test("Esc and ✕ close once; invalidate/input/mouse callbacks are inert after disposal", () => {
  const mounted = mount();
  paint(mounted, 100);
  const before = mounted.renders();
  mounted.view.invalidate();
  assert.equal(mounted.renders(), before + 1);
  mounted.view.handleInput("2");
  assert.equal(mounted.renders(), before + 2);
  mounted.view.handleInput("\x1b");
  assert.equal(mounted.closes(), 1);
  const afterClose = mounted.renders();
  mounted.view.dispose();
  mounted.view.dispose();
  mounted.view.invalidate();
  mounted.view.handleInput("3");
  mounted.view.handleMouse({ type: "wheel", wheelDelta: 1, x: 2, y: 4, width: 100, height: 24 });
  assert.equal(mounted.renders(), afterClose);
  assert.equal(mounted.closes(), 1);

  const closeByPointer = mount();
  const top = plain(paint(closeByPointer, 100)[0]);
  const x = top.indexOf("✕");
  assert(x >= 0, top);
  for (const neighbor of [x - 1, x + 1, x + 2, x + 3]) {
    click(closeByPointer.view, neighbor, 0);
    assert.equal(closeByPointer.closes(), 0, "adjacent padding and frame never close");
  }
  click(closeByPointer.view, x, 1);
  assert.equal(closeByPointer.closes(), 0, "another row in the same column never closes");
  assert.deepEqual(click(closeByPointer.view, x, 0), { handled: true });
  assert.equal(closeByPointer.closes(), 1);
  click(closeByPointer.view, x, 0);
  assert.equal(closeByPointer.closes(), 1);
});
