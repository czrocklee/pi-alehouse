import assert from "node:assert/strict";
import test from "node:test";
import { AgentsPanel } from "../../../dist/packages/steward/ui/agents-panel.js";
import { RunResultReader } from "../../../dist/packages/steward/ui/run-result.js";
import { graphemes, previewText, wrapPlainText } from "../../../dist/packages/steward/ui/text.js";
import { ended, fixture, task, until } from "../../support/controller-fixture.mjs";
import { detailView, plainTheme } from "../../support/detail-fixture.mjs";

const view = detailView("oak");

function pages(chunks) {
  return {
    getResult(_id, { cursor }) {
      const index = Number(cursor ?? 0);
      return {
        snapshot: view,
        text: chunks[index],
        next_cursor: index + 1 < chunks.length ? String(index + 1) : undefined,
      };
    },
  };
}

function interruptEnd(t, interrupt) {
  const result = pages(["first page\n".repeat(40), "second page\n", "last page"]);
  const reads = [];
  const reader = {
    identity: view,
    listRuns: () => [view],
    view: () => view,
    getResult(id, options) {
      reads.push(options.cursor);
      if (options.cursor === "1" && reads.length === 2) interrupt(pane);
      return result.getResult(id, options);
    },
  };
  const pane = new AgentsPanel({
    tui: { terminal: { columns: 100, rows: 30 }, requestRender() {} },
    theme: plainTheme,
    initialAgentId: "",
    runsSource: { reader },
    snapshot: () => [],
    transcript: () => undefined,
    done() {},
  });
  t.after(() => pane.dispose());
  const paint = (key) => {
    if (key) pane.handleInput(key);
    return pane.render(100).join("\n");
  };
  assert.match(paint(), /^Runs/);
  assert.match(paint("\r"), /first page/);
  assert.deepEqual(reads, [undefined]);
  const interrupted = paint("\x1b[F");
  assert.doesNotMatch(interrupted, /first page|second page|last page/);
  return { paint, reads };
}

test("disposing the panel during the second result page stops End immediately", (t) => {
  const { paint, reads } = interruptEnd(t, (pane) => pane.dispose());
  assert.deepEqual(reads, [undefined, "1"]);
  assert.equal(paint(), "");
});

test("Esc during the second result page cancels End but leaves the Run readable", (t) => {
  const { paint, reads } = interruptEnd(t, (pane) => pane.handleInput("\x1b"));
  assert.deepEqual(reads, [undefined, "1"]);
  assert.match(paint(), /^Runs[\s\S]*oak #1/);
  assert.match(paint("\r"), /first page/);
  assert.match(paint("\x1b[F"), /last page/);
});

test("Home during a pending End keeps the first page in view", (t) => {
  const { paint, reads } = interruptEnd(t, (pane) => pane.handleInput("\x1b[H"));
  assert.match(paint(), /first page/);
  assert.deepEqual(reads, [undefined, "1"]);
  assert.match(paint("\x1b[F"), /last page/);
});

test("a repaint of the same result during End neither cancels nor repeats a page", (t) => {
  const { paint, reads } = interruptEnd(t, (pane) => pane.render(100));
  assert.match(paint(), /last page/);
  assert.deepEqual(reads, [undefined, "1", "2"]);
});

test("a discarded taller paint cannot pin the retry to the end of the result", () => {
  const result = new RunResultReader();
  const reader = pages(["one\ntwo\nthree\nfour", "\nfive"]);
  const scroll = { offset: 1, moves: [] };
  const read = (height) => result.read(reader, view, 40, scroll, { height });
  assert.match(read(2).note, /More/);
  // The taller paint fetches the last page and fits it exactly, but the user
  // never saw that frame. Retry with the same pending scroll position.
  assert.equal(read(4).lines.at(-1), "five");
  assert.equal(read(2).lines[scroll.offset], "two");
});

test("a synchronous repaint during a page read cannot append that page twice", (t) => {
  const result = new RunResultReader();
  const reader = pages(["start\n", "last line"]);
  const read = () => result.read(reader, view, 40, { offset: Infinity, moves: [] });
  const get = reader.getResult;
  let nested = false;
  t.mock.method(reader, "getResult", (id, options) => {
    if (options.cursor && !nested) {
      nested = true;
      read();
    }
    return get(id, options);
  });
  read();
  assert.ok(nested);
  assert.deepEqual(read().lines, ["start", "last line"]);
});

test("a narrow result keeps both the cut and paging cues alongside the failure glyph", () => {
  const failed = detailView("oak", {
    status: "failed",
    outcome: { error: "long error ".repeat(10) },
  });
  const reader = {
    getResult: () => ({
      snapshot: failed,
      text: "line\n".repeat(20),
      next_cursor: "more",
      retained_chars: 200,
      total_chars: 300,
    }),
  };
  for (const width of [10, 22, 32]) {
    const { note } = new RunResultReader().read(reader, failed, width, { offset: 1, moves: [] });
    assert.match(note, /^✗.*(?:cut|Truncated).*↓/);
    assert.ok(note.length <= width, note);
  }
});

test("a later summary cannot erase the failure after an unsupported CSI on page one", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const run = await c.submit("check", task("Check parser", { name: "oak" }));
  await until(() => ports[0]?.streaming);
  const first = "\x1b[?25lFAIL parser.test.ts\n".padEnd(16_384, ".");
  ports[0].finish(first + "\nsummary: \x1b[31m1 failed\x1b[0m");
  await ended(c, run);

  const selected = c.reader.view(run.run_id);
  const result = new RunResultReader();
  const read = (offset) => result.read(c.reader, selected, 80, { offset, moves: [] });
  const page = read(1);
  const failure = "\\x1b[?25lFAIL parser.test.ts";
  assert.equal(page.lines[0], failure);
  assert.match(page.note, /more/i);
  assert.doesNotMatch(page.lines.join(""), /summary|\p{Cc}/u);
  const last = read(page.lines.length);
  assert.equal(last.lines[0], failure);
  assert.equal(last.lines.at(-1), "summary: 1 failed");
  assert.doesNotMatch(last.lines.join(""), /\p{Cc}/u);
});

for (const [kind, line, prefix = ""] of [
  ["paragraphs", "檢查 e\u0301 👩‍💻 done\n"],
  ["paragraphs after a character set escape", "檢查 e\u0301 👩‍💻 done\n", "\x1b(B"],
  ["CRLF split at page boundaries", "\n檢查 e\u0301 👩‍💻 done\r"],
  ["one long paragraph", "檢查 e\u0301 👩‍💻 done "],
  ["colored output", "\x1b[34m檢查\x1b[0m OK\r\n"],
]) {
  test(`paging ${kind} does not repeatedly segment the whole retained prefix`, (t) => {
    const chunks = Array(16).fill(line.repeat(64));
    chunks[0] = prefix + chunks[0];
    const all = chunks.join("");
    const expected = wrapPlainText(all, 40);
    const result = new RunResultReader();
    const reader = pages(chunks);
    const segment = graphemes.segment.bind(graphemes);
    let work = 0;
    t.mock.method(graphemes, "segment", (text) => {
      work += text.length;
      return segment(text);
    });
    let through = 1;
    let page;
    for (let i = 0; i < chunks.length; i++) {
      page = result.read(reader, view, 40, { offset: through, moves: [] });
      through = page.lines.length;
    }
    assert.deepEqual(page.lines, expected);
    assert.ok(work < all.length * 3, `${work} units segmented for ${all.length} retained`);
  });
}

test("cached reads do not rescan blank rows before the last page's text", (t) => {
  const result = new RunResultReader();
  const reader = pages(["\n".repeat(100), "done"]);
  const read = (offset) => result.read(reader, view, 40, { offset, moves: [] });
  assert.match(read(0).note, /More/);
  const { lines } = read(Infinity);
  assert.equal(lines[0], "");
  assert.equal(lines.at(-1), "done");
  const blank = t.mock.fn(() => "");
  Object.defineProperty(lines, 50, { get: blank });
  assert.equal(read(Infinity).lines.at(-1), "done");
  assert.equal(blank.mock.callCount(), 0);
});

test("a modifier joined across pages after ANSI removal keeps its leading space", () => {
  const head = "x".repeat(12);
  const reader = pages([`${head} \ud83c`, "\x1b[0m\udffb"]);
  const result = new RunResultReader();
  const { lines } = result.read(reader, view, 12, { offset: Infinity, moves: [] });
  assert.deepEqual(lines, [head, " \u{1f3fb}"]);
});

test("a variation selector joined across pages can change the preceding grapheme's width", () => {
  const head = "x".repeat(11) + "❤️";
  const reader = pages([`${head}\udb40`, "\x1b[0m\udd00"]);
  const result = new RunResultReader();
  const { lines } = result.read(reader, view, 12, { offset: Infinity, moves: [] });
  assert.deepEqual(lines, wrapPlainText(`${head}\u{e0100}`, 12));
});

test("each page and a width change match wrapping the joined protocol and grapheme tails", () => {
  const chunks = [
    "first\r",
    "\n\x1b[3",
    "1mabc\x1b[0m\nwor",
    "d   👩",
    "‍💻 e",
    "\u0301\nnew\x1b",
    "_private\n\x07more\n",
    "\x1b",
    "\\shown\nnext\x9d",
    "secret\n\x9cend",
  ];
  const result = new RunResultReader();
  const reader = pages(chunks);
  const text = chunks.join("");
  const read = (width, offset) => result.read(reader, view, width, { offset, moves: [] });
  let page = read(9, 0);
  for (let i = 1; i < chunks.length && page.note; i++) {
    assert.doesNotMatch(page.lines.join(""), /private|secret|more|\p{Cc}/u);
    page = read(9, page.lines.length);
  }
  assert.equal(page.note, undefined);
  assert.deepEqual(page.lines.slice(0, 2), ["first", "abc"]);
  for (const width of [9, 36, 12]) {
    assert.deepEqual(read(width, Infinity).lines, wrapPlainText(previewText(text), width));
  }
});
