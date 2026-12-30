import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import { artwork, modelId, modelRefs, scenario, slotRows } from "./exhibit.mjs";
import { terminal, xml } from "./terminal.mjs";

const credit = "Current UI · scripted session";

// The posters and the web page share these. Panels keep their own terminal palette.
export const light = { paper: "#f6f2e8", ink: "#163c35", mark: "#a83f20" };
export const dark = { paper: "#102c29", ink: "#f6f1e4", mark: "#f2a33a" };
const classes = ({ paper, ink, mark }) =>
  `.paper{fill:${paper}}.ink{fill:${ink}}.mark{fill:${mark}}.stroke{stroke:${ink}}.ring{stroke:${mark}}`;

// A beer mug with a pi cut out of the glass. The tile keeps the foam light on any page.
const icon = `<rect width="64" height="64" rx="14" fill="#163c35"/>
<g transform="translate(3.5 4.6) scale(.9)">
<path fill="#f2a33a" fill-rule="evenodd" d="M10 20H46V28H49A9 9 0 0 1 58 37V41A9 9 0 0 1 49 50H46V52A5 5 0 0 1 41 57H15A5 5 0 0 1 10 52ZM46 32.5V45.5H49A4.5 4.5 0 0 0 53.5 41V37A4.5 4.5 0 0 0 49 32.5ZM18 28.5A2.75 2.75 0 0 0 18 34H20V48.5A2.75 2.75 0 0 0 25.5 48.5V34H30.5V45C30.5 49 33 51.25 37 51.25A2.5 2.5 0 0 0 37 46.25Q36 46.25 36 45V34H38A2.75 2.75 0 0 0 38 28.5Z"/>
<path fill="#f6f2e8" d="M13 24A7 7 0 0 1 11.5 10.5A9 9 0 0 1 26.5 7.5A9 9 0 0 1 41 9.5A7.3 7.3 0 0 1 44 24Z"/>
</g>`;
export const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
${icon}
</svg>`;

function diagram(selected) {
  const { slots, modelLabels } = scenario;
  const labels = modelRefs.map((ref) => modelLabels?.[ref] ?? modelId(ref));
  assert.equal(
    new Set(labels).size,
    modelRefs.length,
    "Use distinct modelLabels for the cover diagram",
  );
  const ends = modelRefs.map((model, i) => {
    const y = modelRefs.length === 1 ? 90 : 22 + (i * 136) / (modelRefs.length - 1);
    const label = labels[i];
    assert(
      typeof label === "string" && label.trim() && visibleWidth(label) <= 9,
      `Set a short modelLabels entry for ${model} (up to 9 columns)`,
    );
    const active = slots[selected].model === model;
    return {
      y,
      body: `<g opacity="${active ? 1 : 0.7}"><circle cx="204" cy="${y}" r="7" class="${active ? "mark" : "paper"} ring" stroke-width="3"/><text x="225" y="${y + 6}" class="${active ? "mark" : "ink"}">${xml(label)}</text></g>`,
    };
  });
  const paths = slotRows.map(([slot, { model }], i) => {
    const y = 18 + i * 36,
      end = ends[modelRefs.indexOf(model)].y;
    const active = slot === selected;
    return `<g class="${active ? "mark" : "ink"}" opacity="${active ? 1 : 0.7}"><text y="${y + 6}">${xml(slot)}</text><circle cx="45" cy="${y}" r="5"/><path d="M45 ${y}H72 C125 ${y} 115 ${end} 164 ${end}H197" class="${active ? "ring" : "stroke"}" fill="none" stroke-width="${active ? 4 : 2}"/></g>`;
  });
  // Routes into the same model overlap. Paint the selected line last without moving its label.
  const chosen = slotRows.findIndex(([slot]) => slot === selected);
  paths.push(...paths.splice(chosen, 1));
  return `<g class="mono" font-size="19" transform="translate(1050 163)">${paths.join("")}${ends.map((end) => end.body).join("")}</g>`;
}

function poster(frame, { label, title, emphasis, action }, selected) {
  const cover = !!selected;
  const top = cover ? 401 : 186;
  const scale = 1320 / frame.width;
  const height = top + Math.ceil(scale * frame.height) + 84;
  const [, index, section] = /^(\d{2})\s+(.+)$/.exec(label) ?? [];
  assert(index && section, `Expected a two-digit index and section in poster label: ${label}`);
  const masthead = cover
    ? `<svg x="60" y="36" width="54" height="54" viewBox="0 0 64 64">${icon}</svg>
<text x="126" y="80" font-size="48" font-weight="bold" letter-spacing="-2">${xml(artwork.brand)}</text>
<path d="M60 118H1380" class="stroke" stroke-width="2"/>
${diagram(selected)}
<text x="60" y="320" class="sans" font-size="26">${xml(artwork.line1)}</text>
<text x="60" y="358" class="sans" font-size="26">${xml(artwork.line2)}</text>\n`
    : "";
  return {
    width: 1440,
    height,
    body: `<style>
${classes(light)}
.mono{font-family:DM Mono,DejaVu Sans Mono,monospace}.sans{font-family:Inter,Arial,sans-serif}
@media(prefers-color-scheme:dark){${classes(dark)}}
</style>
<rect class="paper" width="1440" height="${height}"/>
<g class="ink" font-family="Georgia,Liberation Serif,serif">
${masthead}<text x="1380" y="${cover ? 73 : 61}" class="mono" font-size="20" text-anchor="end">${xml(action)}</text>
<g transform="translate(60 ${cover ? 177 : 60})">
<path d="M46 -8H96" class="ring" stroke-width="2"/>
<text class="mono mark" font-size="19" letter-spacing="2">${xml(index)}<tspan x="114">${xml(section)}</tspan></text>
<text y="${cover ? 86 : 83}" font-size="${cover ? 88 : 72}" letter-spacing="-3">${xml(title)} <tspan class="mark" font-style="italic">${xml(emphasis)}</tspan></text>
</g>
<text x="60" y="${height - 35}" class="mono" font-size="19">${credit}</text>
</g>
<g transform="translate(60 ${top}) scale(${scale.toFixed(6)})">${frame.body}</g>`,
  };
}

export function illustrate(lines, scene, selected) {
  const frame = terminal(lines);
  const { width, height, body } = scene.heading ? poster(frame, scene.heading, selected) : frame;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title">
<title id="title">${xml(scene.alt)}</title>
<desc>Controlled UI render. The tasks, messages and usage figures are illustrative.</desc>
${body}
</svg>\n`;
}
