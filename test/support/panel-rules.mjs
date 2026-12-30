// What docs/development/panel-style.md asks of every framed panel, checked on painted rows.
import assert from "node:assert/strict";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";

const plainRows = (rows) => rows.map((row) => stripTerminalSequences(row));

function labelRow(rows, edge, borderLabels) {
  if (!borderLabels) return rows.at(edge === "top" ? 1 : -2);
  return rows.at(edge === "top" ? 0 : -1);
}

/** The text of an edge's label, without its frame: on the edge or in its band. */
export function edgeLabel(rows, edge, borderLabels) {
  return stripTerminalSequences(labelRow(rows, edge, borderLabels)).slice(1, -1);
}

const ESC = String.fromCharCode(27);
const UNDERLINED = new RegExp(`${ESC}\\[4m(.*?)${ESC}\\[24m`, "u");

/** The tab that is marked, on the top edge or in the first body row. The theme
 * must underline with SGR 4 and 24. */
export function selectedTab(rows) {
  const [, label] = UNDERLINED.exec(rows.slice(0, 4).join("\n")) ?? [];
  return label && stripTerminalSequences(label);
}

/** Check one frame. `where` names it in a failure. */
export function assertPanelRules(rows, { width, borderLabels, focused, where }) {
  const plain = plainRows(rows);
  const seen = `${where}\n${plain.join("\n")}`;
  for (const row of rows) assert.equal(visibleWidth(row), width, seen);
  assert.match(plain[0], /^╭.*╮$/u, seen);
  assert.match(plain.at(-1), /^╰.*╯$/u, seen);
  for (const row of plain.slice(1, -1)) assert.match(row, /^[│├].*[│┤┃]$/u, seen);
  const top = labelRow(plain, "top", borderLabels).slice(1, -1);
  const hints = labelRow(plain, "bottom", borderLabels).slice(1, -1);
  for (const label of [top, hints]) {
    assert.doesNotMatch(label, /\.\.\./u, `clips with one cell, ${seen}`);
    // A dot separates two groups, so it never starts, ends or doubles.
    assert.doesNotMatch(label, /^[\s─]*·|·[\s─✕]*$|·\s+·/u, `loose dot, ${seen}`);
  }
  if (focused) assert.match(hints, /\bEsc\b/u, `a focused panel shows Esc, ${seen}`);
  else assert.doesNotMatch(hints, /Esc|Enter|Tab|↑↓/u, `keys show only with focus, ${seen}`);
}

const KEYS = { Esc: ESC, Enter: "\r", Tab: "\t", ".": ".", "Ctrl+S": "\x13" };

/** The keys on the bottom edge as painted: `key` is what the terminal sends, and
 * `x` and `y` the first cell of each. A letter is found in its label by its bold. */
export function paintedHints(rows, borderLabels) {
  const y = rows.length + (borderLabels ? -1 : -2);
  const bold = new RegExp(`${ESC}\\[1m(.*?)${ESC}\\[22m`, "gu");
  const hints = [];
  for (const match of rows[y].matchAll(bold)) {
    const name = stripTerminalSequences(match[1]);
    if (/^[↑↓←→]+$/u.test(name)) continue; // One hint for two keys, not a button.
    const key = name in KEYS ? KEYS[name] : /^\p{L}$/u.test(name) ? name.toLowerCase() : undefined;
    if (key !== undefined)
      hints.push({ name, key, x: visibleWidth(rows[y].slice(0, match.index)), y });
  }
  return hints;
}

/**
 * Whatever the panel, a click on a painted key does what the key does.
 * `open` returns a new panel in the state under test:
 * `{ paint(), key(data), click(x, y), outcome() }`. Returns the keys it saw.
 */
export function assertHintsAct(open, { borderLabels, where, except = [] }) {
  const first = open();
  const hints = paintedHints(first.paint(), borderLabels).filter(
    ({ name }) => !except.includes(name),
  );
  for (const { name, key, x, y } of hints) {
    const [pressed, clicked] = [open(), open()];
    const before = plainRows(pressed.paint());
    clicked.paint();
    pressed.key(key);
    clicked.click(x, y);
    const [byKey, byClick] = [pressed, clicked].map((panel) => ({
      outcome: panel.outcome(),
      rows: plainRows(panel.paint()),
    }));
    const seen = `${name} ${where}\n${before.join("\n")}`;
    assert.deepEqual(byClick, byKey, seen);
    const idle = { outcome: first.outcome(), rows: before };
    assert.notDeepEqual(byKey, idle, `a key that is shown does something, ${seen}`);
  }
  return hints.map(({ name }) => name);
}
