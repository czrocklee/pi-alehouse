import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { AgentsPanel } from "../../../dist/packages/steward/ui/agents-panel.js";
import { ended, fixture, task, until } from "../../support/controller-fixture.mjs";
import { detailView, plainTheme as theme } from "../../support/detail-fixture.mjs";

const enter = "\r",
  esc = "\x1b",
  end = "\x1b[F",
  home = "\x1b[H";

function browse(t, reader, frame = false) {
  let width = 88;
  const reads = [];
  const views = [];
  const pane = new AgentsPanel({
    tui: { terminal: { columns: 120, rows: 35 }, requestRender() {} },
    theme,
    frame,
    initialAgentId: "",
    snapshot: () => [],
    transcript: () => assert.fail("a result is not a transcript"),
    runsSource: {
      reader: {
        get identity() {
          return reader.identity;
        },
        listRuns: () => reader.listRuns(),
        stats: () => reader.stats(),
        view(id) {
          views.push(id);
          return reader.view(id);
        },
        getResult(id, options) {
          reads.push([id, options.cursor]);
          return reader.getResult(id, options);
        },
      },
    },
    done() {},
  });
  t.after(() => pane.dispose());
  const render = (key, columns = width) => {
    width = columns;
    if (key) pane.handleInput(key);
    const lines = pane.render(width);
    for (const line of lines) assert(visibleWidth(line) <= width, line);
    return lines;
  };
  const paint = (key, columns) => render(key, columns).map(stripTerminalSequences).join("\n");
  return { pane, paint, render, reads, views };
}

for (const frame of [false, true]) {
  test(`Runs scroll the exact retained result through reuse, release and reflow (frame=${frame})`, async (t) => {
    const { controller: c, ports } = await fixture(t);
    const first = await c.submit("first", task("Check parser", { name: "oak" }));
    await until(() => ports[0]?.streaming);
    const start = "FAIL parser\n" + "report\n".repeat(1800);
    // The first cursor falls inside a multiline terminal protocol.
    const text =
      start.padEnd(16_381, "x") +
      "\x1b]0;PRIVATE\nPAYLOAD\x07\n\x1b[31mred\x1b[0m\u202eRTL\u202c\x08\nparser tail ✅";
    ports[0].finish(text);
    await ended(c, first);
    const next = await c.submit("next", {
      resume: first.agent_id,
      prompt: "fix",
      description: "Fix parser",
    });
    await until(() => ports[0].streaming);
    ports[0].finish("Fixed");
    await ended(c, next);
    await c.release(first.agent_id);

    const { paint, render, reads, views } = browse(t, c.reader, frame);
    const list = paint(undefined, 28);
    assert.match(list, /oak #2.*Fix parser/);
    assert.doesNotMatch(list, /Cost|Time/);
    assert.deepEqual(views, [next.run_id]);
    assert.match(paint(end), /▸.*oak #1/);
    assert.deepEqual(reads, []);
    const top = paint(enter);
    assert.match(top, /FAIL parser/);
    assert.match(top, /More result text/);
    assert.doesNotMatch(top, /incomplete|Truncated|Fixed/);
    paint(undefined, 88);
    assert.deepEqual(reads, [[first.run_id, undefined]]);
    let bottom;
    if (frame) bottom = paint(end);
    else {
      for (let i = 0; i < 120 && !bottom?.includes("parser tail"); i++) bottom = paint("\x1b[6~");
    }
    assert.match(bottom, /parser tail ✅/);
    assert.doesNotMatch(bottom, /PRIVATE|PAYLOAD|Fixed|Truncated|More result text/);
    if (!frame) {
      const raw = render().slice(1, -1).join("");
      assert.match(raw, /red\\u202eRTL\\u202c\\x08/);
      assert.doesNotMatch(raw, /PRIVATE|PAYLOAD|[\p{Cc}\p{Bidi_Control}]/u);
    }
    assert.match(paint("I"), /controlled/);
    assert.match(paint("i"), /parser tail ✅/);
    assert.match(paint(home), /FAIL parser/);
    assert.equal(reads.length, 2);
    assert.equal(reads[1][0], first.run_id);
    assert.ok(reads[1][1]);
  });
}

for (const position of ["middle", "end"]) {
  test(`reflow keeps the ${position} of a retained log in view without rereading it`, async (t) => {
    const { controller: c, ports } = await fixture(t);
    const run = await c.submit("log", task("Check suite", { name: "oak" }));
    await until(() => ports[0]?.streaming);
    const log = Array.from(
      { length: 600 },
      (_, n) => `Test${1000 + n} · 檢查 parser output and compare the expected tokens`,
    );
    ports[0].finish([...log, "FINAL CHECK FAILED"].join("\n"));
    await ended(c, run);
    const { paint, reads } = browse(t, c.reader);
    paint(undefined, 80);
    paint(enter);
    const at = paint(position === "middle" ? "\x1b[6~" : end);
    const marker = position === "middle" ? at.match(/Test\d+/)?.[0] : "FINAL CHECK FAILED";
    assert.ok(marker && marker !== "Test1000" && at.includes(marker));
    const count = reads.length;
    for (const width of [46, 80]) {
      const resized = paint(undefined, width);
      assert.ok(resized.includes(marker), `${marker} missing at ${width}: ${resized}`);
    }
    assert.equal(reads.length, count);
    assert.match(paint(home), /Test1000/);
  });
}

for (const [key, retryWidth, first] of [
  [undefined, 120, "mark01524"],
  ["j", 120, "mark01536"],
  [undefined, 30, "mark01530"],
  ["j", 40, "mark01532"],
]) {
  test(`reflow survives a nested paint at width ${retryWidth} (pending Down=${!!key})`, async (t) => {
    const { controller: c, ports } = await fixture(t);
    const run = await c.submit("log", task("Check suite", { name: "oak" }));
    await until(() => ports[0]?.streaming);
    const log = Array.from({ length: 4000 }, (_, i) => `mark${String(i).padStart(5, "0")} `);
    ports[0].finish(log.join(""));
    await ended(c, run);
    let nested;
    const { pane, render, reads } = browse(t, {
      ...c.reader,
      getResult(id, options) {
        if (reads.length === 2) nested = render(undefined, retryWidth);
        return c.reader.getResult(id, options);
      },
    });
    render(undefined, 30);
    render(enter);
    pane.handleMouse({ type: "wheel", wheelDelta: 510 });
    assert.match(render()[1], /^mark01530/);
    assert.equal(reads.length, 1);

    // At 120 columns the row containing 1530 starts at 1524. A discarded
    // wide frame must not move the anchor if the next paint is narrow again.
    assert.deepEqual(render(key, 120), []);
    assert.deepEqual(nested, []);
    const top = render()[1];
    assert.equal(top.split(" ")[0], first);
    assert.equal(render()[1], top, "a later paint must not replay queued input");
    assert.equal(reads.length, 2);
  });
}

test("reflow keeps a word carried to the next row with an overwide first grapheme", (t) => {
  const run = detailView("oak");
  const conjunct = "क्".repeat(13) + "क";
  const text = `12345678901 ${conjunct}ABCDEFGHIJK` + "abcdefghijklmnopqrstuvwxyz".repeat(16);
  const { render } = browse(t, {
    identity: run,
    listRuns: () => [run],
    view: () => run,
    getResult: () => ({ snapshot: run, text }),
  });
  render(undefined, 12);
  render(enter);
  assert.equal(render("j")[1], "…ABCDEFGHIJK");
  assert.equal(render(undefined, 13)[1], "…ABCDEFGHIJKa");
  assert.equal(render(undefined, 12)[1], "…ABCDEFGHIJK");
});

test("a clipped Run title has the complete Agent name in Info", (t) => {
  const name = "integration-a-validation";
  const run = detailView("oak", { name });
  const { paint } = browse(t, {
    identity: run,
    listRuns: () => [run],
    view: () => run,
    getResult: () => ({ snapshot: run, text: "Checked" }),
  });
  paint(undefined, 20);
  assert.ok(!paint(enter).includes(name));
  const info = paint("i").split("\n").slice(1).join("").replace(/\s/g, "");
  assert.ok(info.includes(name), info);
});

test("a Run's cost is distinct from the cumulative Agent cost, zero and unknown", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const first = await c.submit("first", task("Review", { name: "oak" }));
  await until(() => ports[0]?.streaming);
  ports[0].callbacks.runtime({
    activity: "tool",
    usage: { byModel: { "fixture/controlled": { cost: 2 } } },
  });
  ports[0].finish();
  await ended(c, first);
  const next = await c.submit("again", {
    resume: first.agent_id,
    prompt: "retest",
    description: "Retest",
  });
  await until(() => ports[0].streaming);
  const { paint } = browse(t, c.reader);
  assert.match(paint(), /oak #2.*Retest\s+\? /);
  const usage = (cost, partial = []) =>
    ports[0].callbacks.runtime({
      activity: "tool",
      usage: { byModel: { "fixture/controlled": { cost } }, partial },
    });
  usage(0);
  assert.match(paint(), /oak #2.*Retest\s+\$0\.00/);
  usage(0.679, ["cost"]);
  ports[0].finish();
  await ended(c, next);
  assert.match(paint(), /oak #2.*≥\$0\.67[\s\S]*oak #1.*\$2\.00/);
  paint(enter);
  const info = paint("i");
  assert.match(info, /cost\s+≥\$0\.67/);
  assert.doesNotMatch(info, /\$2\.|calls\s+0 uses/);
});

test("queued Runs explain provider and dependency waits without reading output", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const first = await c.submit("first", task("Test", { name: "oak" }));
  await until(() => ports[0]?.streaming);
  await c.submit("peer", task("Review", { name: "elm" }));
  await c.submit("later", task("Retest", { name: "ash", after: [first.run_id] }));
  const { paint, reads } = browse(t, c.reader);
  assert.match(paint(), /Waiting for oak #1/);
  assert.match(paint(enter), /Waiting for oak #1/);
  assert.match(paint("i"), /after\s+oak #1/);
  paint(esc);
  assert.match(paint("j"), /Waiting for provider capacity.*fixture 1\/1/);
  assert.match(paint(enter), /Waiting for provider capacity.*fixture 1\/1/);
  assert.deepEqual(reads, []);
});

test("live previews refresh, settle once, and mark retained text loss even at the end", async (t) => {
  const { controller: c, ports } = await fixture(t, { controller: { output_chars: 64 } });
  const run = await c.submit("first", task("Check", { name: "oak" }));
  await until(() => ports[0]?.streaming);
  const { paint } = browse(t, c.reader);
  paint();
  assert.match(paint(enter), /No result text yet[\s\S]*Live preview/);
  ports[0].callbacks.output({ text: "progress", total_chars: 8, truncated: false });
  assert.match(paint(), /progress[\s\S]*Live preview/);
  ports[0].finish("progress\nFinal answer " + "x".repeat(60) + "unretained");
  await ended(c, run);
  const result = paint(end);
  assert.match(result, /Final answer[\s\S]*Truncated/);
  assert.doesNotMatch(result, /Live preview|unretained/);
});

for (const [kind, cue, suffix] of [
  ["success", /Truncated/i, "DISCARDED"],
  ["error", /failed/i, ""],
  ["aborted", /stopped/i, ""],
]) {
  test(`paging keeps the ${cue.source} cue before and after End`, async (t) => {
    const kept = "line\n".repeat(3400) + "retained tail";
    const { controller: c, ports } = await fixture(t, {
      controller: { output_chars: kept.length },
    });
    const run = await c.submit("first", task("Probe", { name: "oak" }));
    await until(() => ports[0]?.streaming);
    if (kind === "aborted") c.stop(run.run_id);
    ports[0].finish(kept + suffix, kind, kind === "error" ? "Probe error" : undefined);
    await ended(c, run);
    const { paint } = browse(t, c.reader);
    paint();
    const first = paint(enter);
    assert.match(first, cue);
    assert.match(first, /More result text below/i);
    const last = paint(end);
    assert.match(last, /retained tail/);
    assert.match(last, cue);
    assert.doesNotMatch(last, /More result text below|DISCARDED/i);
  });
}

test("a narrow question result keeps the retention warning after End", async (t) => {
  const kept = "line\n".repeat(3400) + "tail";
  const { controller: c, ports } = await fixture(t, { controller: { output_chars: kept.length } });
  const run = await c.submit("first", task("Probe", { name: "oak" }));
  await until(() => ports[0]?.streaming);
  ports[0].callbacks.question("Which file?");
  ports[0].finish(kept + "discarded");
  await ended(c, run);
  const { paint } = browse(t, c.reader);
  paint(undefined, 12);
  assert.match(paint(enter), /\?.*!.*cut.*↓/);
  const last = paint(end);
  assert.match(last, /tail[\s\S]*\?.*!.*cut/);
  assert.doesNotMatch(last, /cut.*↓|discarded/);
  assert.match(paint(undefined, 20), /\?.*!.*(?:cut|Truncated)/);
});

test("a failed Run with uncertain retention shows its prefix, not the conflicting output", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const run = await c.submit("first", task("Probe", { name: "oak" }));
  await until(() => ports[0]?.streaming);
  ports[0].callbacks.output({ text: "original", total_chars: 8, truncated: false });
  // Same revision: Hearth may keep the prefix but cannot confirm a replacement.
  ports[0].finish("conflicting");
  await ended(c, run);
  const { paint } = browse(t, c.reader);
  assert.match(paint(), /failed/);
  const result = paint(enter);
  assert.match(result, /original[\s\S]*may be incomplete/);
  assert.doesNotMatch(result, /conflicting|not kept/);
  assert.match(paint(undefined, 12), /✗.*!.*\?/);
  assert.match(paint("I", 88), /EXECUTION_OUTPUT_REGRESSED/);
});

test("an empty result keeps the reader's place in a long question on resize", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const run = await c.submit("first", task("Probe", { name: "oak" }));
  await until(() => ports[0]?.streaming);
  ports[0].callbacks.question(Array.from({ length: 200 }, (_, i) => `word${i}`).join(" "));
  ports[0].finish("");
  await ended(c, run);
  const { pane, render, reads } = browse(t, c.reader);
  render(undefined, 18);
  assert.equal(render(enter)[1], "No result text.");
  pane.handleMouse({ type: "wheel", wheelDelta: 20 });
  assert.equal(render()[1], "word41 word42");
  assert.match(render(undefined, 48)[1], /\bword41\b/);
  assert.deepEqual(reads, [[run.run_id, undefined]]);
  assert.equal(c.reader.getResult(run.run_id).text, "");
});

test("a past question says asked, not that the parent can still answer it", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const run = await c.submit("first", task("Probe", { name: "oak" }));
  await until(() => ports[0]?.streaming);
  ports[0].callbacks.question("Which parser?");
  ports[0].finish("");
  await ended(c, run);
  const pending = c.reader.pendingQuestion(run.agent_id);
  assert.ok(pending);
  const { paint } = browse(t, c.reader);
  assert.match(paint(), /oak #1 +Probe · needs answer\b/);
  const result = paint(enter);
  assert.match(result, /No result text\./);
  assert.match(result, /Asked:? Which parser\?/);
  assert.deepEqual(c.reader.pendingQuestion(run.agent_id), pending);
  await c.release(run.agent_id);
  assert.match(paint(), /Which parser\?[\s\S]*asked/);
  assert.doesNotMatch(paint("i"), /needs answer|q_[a-f0-9]{32}/);
  assert.match(paint(esc), /oak #1 +Probe · asked\b/);
});

test("a failed Run's question is not its result text", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const run = await c.submit("first", task("Probe", { name: "oak" }));
  await until(() => ports[0]?.streaming);
  ports[0].callbacks.question("Which parser?");
  ports[0].finish("", "error", "Probe error");
  await ended(c, run);
  const { paint } = browse(t, c.reader);
  paint();
  const result = paint(enter);
  assert.match(result, /failed/i);
  assert.match(result, /No result text\./);
  assert.match(result, /Asked:? Which parser\?/);
  assert.doesNotMatch(result, /needs answer/i);
});

test("empty and refused results are distinct and cannot leak another Run's text", (t) => {
  const view = detailView("oak");
  let result = { text: "" };
  const { paint } = browse(t, {
    identity: view,
    listRuns: () => [view],
    view: () => view,
    getResult: () => ({ snapshot: view, ...result }),
  });
  paint();
  assert.match(paint(enter), /No result text\./);
  paint(esc);
  result = { text: "Wrong result", snapshot: { ...view, generation: "other" } };
  const refused = paint(enter);
  assert.match(refused, /Result unavailable/);
  assert.doesNotMatch(refused, /Wrong result|No result text/);
});
