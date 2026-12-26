import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import {
  activityRun as run,
  italic,
  italicTheme,
  paintRunning,
  plain as plainTheme,
  renderRunningActivity,
} from "./widget-source.mjs";

const activity = (current, theme = plainTheme, width = 100) =>
  renderRunningActivity(current, theme, width);

test("the compact gap between clock and activity is exactly one ASCII space", () => {
  for (const [current, tail] of [
    [run(), "thinking…"],
    [run({ channel: "thinking", thinking: "" }), "thinking…"],
    [run({ channel: "text", preview: "" }), "replying…"],
    [run({ channel: "thinking", thinking: "考虑中" }), "thinking: 考虑中"],
    [run({ channel: "text", preview: "回复 👩‍💻" }), "replying: 回复 👩‍💻"],
    [run({ active_tools: [{ name: "read", detail: "src/文件.ts" }] }), "reading src/文件.ts"],
    [run({ active_tools: [{ name: "bash", detail: "printf hello" }] }), "running printf hello"],
    [run({ active_tools: [{ name: "grep", detail: "gap|pattern" }] }), "searching gap|pattern"],
  ]) {
    assert.equal(activity(current), `  ⎿  1s ${tail}`);
  }
});

test("without a current turn the subline has neither clock nor stray gap", () => {
  assert.equal(activity(run({ turn_elapsed_ms: undefined })), "  ⎿  thinking…");
  assert.equal(activity(run({ finishing: true })), "  ⎿  finishing…");
  assert.equal(activity(run({ status: "stopping" })), "  ⎿  stopping…");
});

test("the clock stays upright and warning-tinted at one minute while the activity italicizes", () => {
  for (const [turn_elapsed_ms, clock, color] of [
    [1_200, "1s", "dim"],
    [61_000, "1m01s", "warning"],
  ]) {
    const paints = [];
    const theme = {
      bold: (text) => text,
      fg: (paint, text) => {
        paints.push([paint, text]);
        return text;
      },
      italic,
    };
    const current = run({ channel: "text", preview: "检查 👩‍💻", turn_elapsed_ms });
    const [header, line] = paintRunning(current, theme, 100);
    assert.ok(
      paints.some(([paint, text]) => paint === color && text === clock),
      JSON.stringify(paints),
    );
    assert.ok(
      paints.every(([paint, text]) => paint !== "dim" || text !== " "),
      "the gap is a plain space, not a painted separator",
    );
    assert.equal(stripTerminalSequences(line), `     ⎿  ${clock} replying: 检查 👩‍💻`);
    assert.equal(line, `     ⎿  ${clock} ` + italic("replying: 检查 👩‍💻"));
    assert.equal(header, stripTerminalSequences(header), "the header stays upright");
  }
});

test("CJK, emoji and dirty text clip after the gap without overrunning the width", () => {
  const dirty = "\u001b[31m检查\u001b[0m 👩‍💻 é\u0007\u202e\t tail";
  for (const state of [
    { channel: "thinking", thinking: dirty },
    { channel: "text", preview: dirty },
    { active_tools: [{ name: "bash", detail: dirty }] },
  ]) {
    for (const width of [10, 12, 16, 20, 40, 100]) {
      const current = run(state);
      const line = activity(current, plainTheme, width);
      assert.ok(visibleWidth(line) <= width, `${width}: ${JSON.stringify(line)}`);
      assert.doesNotMatch(stripTerminalSequences(line), /[\p{Cc}\p{Bidi_Control}]/u);
      const styled = activity(current, italicTheme, width);
      assert.equal(stripTerminalSequences(styled), stripTerminalSequences(line));
      assert.ok(visibleWidth(styled) <= width, `${width}: styled overrun`);
    }
    const full = stripTerminalSequences(activity(run(state), plainTheme, 200));
    assert.match(full, /^ {2}⎿ {2}1s /);
    assert.ok(full.includes(state.active_tools ? "\\x1b[31m检查\\x1b[0m 👩‍💻" : "检查 👩‍💻"), full);
  }
});
