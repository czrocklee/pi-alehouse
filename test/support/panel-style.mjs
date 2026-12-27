import assert from "node:assert/strict";
import { stripVTControlCharacters as plain } from "node:util";

// The panel fixtures use simple SGR colors, not indexed or true-color sequences.
const resets = {
  22: [1, 2],
  24: [4],
  39: [30, 31, 32, 33, 34, 35, 36, 37, 90, 94],
  49: [44],
};

/** Compare effective styles independently of where the renderer splits spans. */
export function styledText(row) {
  const state = new Set();
  return row.split("\x1b[").flatMap((part, index) => {
    const end = index === 0 ? -1 : part.indexOf("m");
    if (end >= 0) {
      for (const code of part.slice(0, end).split(";").map(Number)) {
        if (code === 0) state.clear();
        else if (resets[code]) for (const removed of resets[code]) state.delete(removed);
        else {
          if (resets[39].includes(code)) for (const fg of resets[39]) state.delete(fg);
          state.add(code);
        }
      }
    }
    const style = [...state].sort((a, b) => a - b);
    // Pi also closes any OSC 8 link between composed screen segments.
    return plain(part.slice(end + 1))
      .split("")
      .map((char) => [char, style]);
  });
}

export function assertAnsiStyle(row, fragment, expected, from = 0) {
  assert.ok(row, `missing row for ${fragment}`);
  const start = plain(row).indexOf(fragment, from);
  assert.ok(start >= 0, `missing ${JSON.stringify(fragment)} in ${plain(row)}`);
  assert.deepEqual(
    styledText(row).slice(start, start + fragment.length),
    fragment.split("").map((char) => [char, expected]),
    `${fragment} on ${plain(row)}`,
  );
}
