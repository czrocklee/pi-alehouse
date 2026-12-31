import assert from "node:assert/strict";
import { renderFakeCursor, visibleWidth } from "@earendil-works/pi-tui";

// Extended Base16 indices. Only the terminal resolves Pi's indexed colors.
const espresso = [
  "#2d2d2d",
  "#d25252",
  "#a5c261",
  "#ffc66d",
  "#6c99bb",
  "#d197d9",
  "#bed6ff",
  "#cccccc",
  "#515151",
  "#d25252",
  "#a5c261",
  "#ffc66d",
  "#6c99bb",
  "#d197d9",
  "#bed6ff",
  "#ffffff",
  "#f9a959",
  "#f97394",
  "#393939",
  "#515151",
  "#b4b7b4",
  "#e0e0e0",
];
const oneLight = [
  "#fafafa",
  "#ca1243",
  "#50a14f",
  "#c18401",
  "#4078f2",
  "#a626a4",
  "#0184bc",
  "#383a42",
  "#a0a1a7",
  "#ca1243",
  "#50a14f",
  "#c18401",
  "#4078f2",
  "#a626a4",
  "#0184bc",
  "#090a0b",
  "#d75f00",
  "#986801",
  "#f0f0f1",
  "#e5e5e6",
  "#696c77",
  "#202227",
];
// Contrast the panel with the page: Espresso on light pages, One Light on dark ones.
const darkPage = oneLight.map((c, i) => `.f${i}{fill:${c}}.s${i}{stroke:${c}}`).join("");
const fill = (index) => `fill="${espresso[index]}" class="f${index}"`;
const stroke = (index) => `stroke="${espresso[index]}" class="s${index}"`;

export const xml = (s) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// Borders and bar cells must join even when the viewer substitutes a fallback font.
const strokes = {
  "╭": "M6 26V19Q6 13 12 13",
  "╮": "M0 13Q6 13 6 19V26",
  "╰": "M6 0V7Q6 13 12 13",
  "╯": "M0 13Q6 13 6 7V0",
  "├": "M6 0V26M6 13H12",
  "┤": "M6 0V26M6 13H0",
  "│": "M6 0V26",
  "┃": "M6 0V26",
  "└": "M6 0V13H12",
  "⎿": "M3 4V17H12",
  "✕": "M1 8L11 18M1 18L11 8",
};

function style(state, code) {
  const args = code.split(";").map(Number);
  while (args.length) {
    const n = args.shift();
    if (n === 0) state = {};
    else if (n === 1) state.bold = true;
    else if (n === 2) state.dim = true;
    else if (n === 22) state.bold = state.dim = false;
    else if (n === 3 || n === 23) state.italic = n === 3;
    else if (n === 4 || n === 24) state.underline = n === 4;
    else if (n === 39) delete state.fg;
    else if (n === 49) delete state.bg;
    else if (n === 38 || n === 48) {
      assert.equal(args.shift(), 5, "Expected an indexed terminal color");
      const index = args.shift();
      assert(espresso[index], "Color outside the gallery palette");
      state[n === 38 ? "fg" : "bg"] = index;
    } else throw new Error(`Unexpected gallery SGR ${n}`);
  }
  return state;
}

function row(line, y) {
  let x = 0;
  let s = {};
  const elements = [];
  function paint(text) {
    assert(!/\p{C}/u.test(text), "Unexpected control in gallery frame");
    const fg = s.fg ?? 7;
    if (s.bg !== undefined && text)
      elements.push(
        `<rect x="${x}" width="${visibleWidth(text) * 12}" height="26" ${fill(s.bg)}/>`,
      );
    const dim = s.dim ? ' opacity="0.65"' : "";
    for (const part of text.split(/(─+|╌+|█+|░+|[╭╮╰╯├┤│┃└⎿✕▎]| {2,})/u)) {
      if (!part) continue;
      const width = visibleWidth(part) * 12;
      const weight = part === "┃" ? 3.2 : s.bold ? 2 : 1.3;
      if (Object.hasOwn(strokes, part)) {
        elements.push(
          `<path transform="translate(${x})" d="${strokes[part]}" ${stroke(fg)} stroke-width="${weight}" fill="none"${dim}/>`,
        );
      } else if (part[0] === "─" || part[0] === "╌") {
        elements.push(
          `<path d="M${x} 13h${width}" ${stroke(fg)} stroke-width="${weight}"${part[0] === "╌" ? ' stroke-dasharray="4 2"' : ""}${dim}/>`,
        );
      } else if (part === "▎" || part[0] === "█") {
        elements.push(
          `<rect x="${x}" width="${part === "▎" ? 3 : width}" height="26" ${fill(fg)}${dim}/>`,
        );
      } else if (part[0] === "░") {
        const dots = [3, 7, 11, 15, 19, 23].map((y, i) => {
          const inset = (i % 2) * 2;
          return `M${x + inset} ${y}h${width - inset}`;
        });
        elements.push(
          `<path d="${dots.join("")}" ${stroke(fg)} stroke-width="2" stroke-dasharray="2 2"${dim}/>`,
        );
      } else if (part.trim() || s.underline) {
        // Keep column padding out of textLength: some viewers trim it before stretching the text.
        const content = s.underline ? part : part.replace(/^ +| +$/g, "");
        const start = x + part.indexOf(content) * 12;
        const attr = [
          s.bold && 'font-weight="bold"',
          s.italic && 'font-style="italic"',
          s.underline && 'text-decoration="underline"',
        ]
          .filter(Boolean)
          .join(" ");
        elements.push(
          `<text x="${start}" y="20" ${fill(fg)} textLength="${visibleWidth(content) * 12}"${dim}${attr ? ` ${attr}` : ""}>${xml(content)}</text>`,
        );
      }
      x += width;
    }
  }
  // The compositor emits OSC 8 resets even when there is no link. Never export a target.
  const chunks = line
    .replaceAll("\x1b]8;;\x07", "")
    .replaceAll(renderFakeCursor(" "), "\x1b[48;5;7m \x1b[49m")
    .split("\x1b");
  paint(chunks.shift());
  for (const chunk of chunks) {
    const sgr = /^\[([0-9;]*)m/.exec(chunk);
    assert(sgr, "Unexpected terminal escape in gallery frame");
    s = style(s, sgr[1]);
    paint(chunk.slice(sgr[0].length));
  }
  assert.equal(x, visibleWidth(line) * 12);
  return `<g transform="translate(0 ${y})">${elements.join("")}</g>`;
}

export function terminal(lines) {
  const columns = Math.max(...lines.map(visibleWidth));
  assert(columns > 0 && columns <= 160 && lines.length <= 48, "Check gallery frame size");
  const width = columns * 12 + 40,
    height = lines.length * 26 + 40;
  const body = `<style>@media(prefers-color-scheme:dark){${darkPage}}</style>
<rect width="${width}" height="${height}" rx="14" ${fill(0)}/>
<g transform="translate(20 20)" font-family="DM Mono, DejaVu Sans Mono, Consolas, monospace" font-size="20" xml:space="preserve">
${lines.map((line, i) => row(line, i * 26)).join("\n")}
</g>`;
  return { width, height, body };
}
