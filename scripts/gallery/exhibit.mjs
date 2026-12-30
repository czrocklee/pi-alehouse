import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createJiti } from "jiti";
import { Lexer, walkTokens } from "marked";
import { parse } from "yaml";

const load = createJiti(import.meta.url, { fsCache: false }).import;
const { DELEGATION_SLOTS } = await load("../../packages/steward/settings/delegation.ts");

function readYaml(file) {
  const text = readFileSync(new URL(file, import.meta.url), "utf8");
  try {
    return parse(text, { maxAliasCount: 0 });
  } catch (error) {
    throw new Error(`${file}: ${error.message}`, { cause: error });
  }
}

const { slots, ...story } = readYaml("scenario.yaml");
assert.deepEqual(new Set(Object.keys(slots)), new Set(DELEGATION_SLOTS), "Check the Gallery slots");
export const scenario = {
  ...story,
  slots: Object.fromEntries(DELEGATION_SLOTS.map((id) => [id, slots[id]])),
};
const { views, pages: pageText, artwork, preview: variants } = readYaml("exhibit.yaml");
export { artwork };
export const narrowScreen = "(max-width: 670px)";

// A model ID may itself contain slashes. Only the first separates the provider.
export const modelId = (ref) => ref.slice(ref.indexOf("/") + 1);

// Substitute once: an Agent's message or task name is text, not another template.
export function format(text, values) {
  assert(typeof text === "string" && text.trim(), "Expected nonempty Gallery text");
  return text.replace(/\{(\w+)\}/g, (token, key) => {
    assert(
      Object.hasOwn(values, key) && values[key] != null,
      `Unknown Gallery placeholder ${token} in: ${text}`,
    );
    return values[key];
  });
}

export const slotRows = Object.entries(scenario.slots).toReversed();
export const modelRefs = [...new Set(slotRows.map(([, slot]) => slot.model))];

export function exhibit({ lead, waiting, queued, busy, done }, controls) {
  const routes = slotRows
    .map(([slot, { model, effort }]) => `${slot}: ${modelId(model)}, ${effort}`)
    .join("; ");
  const values = {
    ...scenario.transcript,
    ...controls,
    earlier: scenario.earlier,
    preset: scenario.preset,
    routes,
    models: artwork.models[modelRefs.length - 1],
    lead: lead.name,
    route: `${lead.role}/d${lead.difficulty}`,
    description: lead.description,
    task: lead.task,
    model: lead.model,
    effort: lead.effort,
    file: lead.active_tools[0].detail,
    waiting: waiting.name,
    queued: queued.name,
    queuedRole: queued.role,
    queuedSlot: `d${queued.difficulty}`,
    busy: busy.name,
    busyTask: busy.task,
    done: done.name,
  };
  const fields = (record, placeholders = values) =>
    Object.fromEntries(
      Object.entries(record).map(([key, text]) => [key, format(text, placeholders)]),
    );
  const scenes = Object.fromEntries(
    Object.entries(views).map(([id, { heading, ...view }]) => {
      assert(/^[a-z][a-z0-9-]*$/.test(id), `Invalid Gallery view: ${id}`);
      const scene = fields(view);
      if (heading) scene.heading = fields(heading);
      return [id, scene];
    }),
  );
  return {
    scenes,
    controls,
    note: pageText.note,
    folded: fields(variants.folded),
    variant: (name, data) => fields(variants[name], data),
  };
}

// Marked decodes href. Use its GFM destination span to keep the original Markdown intact.
const inlineLink = new RegExp(Lexer.rules.inline.gfm.link, "d");

export function prefixLinks(text, prefix) {
  const inline = Lexer.lexInline(text);
  walkTokens(inline, ({ type, raw }) => {
    if (type === "image" || type === "html")
      throw new Error(`Gallery captions cannot contain images or raw HTML: ${raw}`);
  });
  if (!prefix) return text;
  function render({ raw, text, href, tokens }) {
    if (href && !/^(?:[a-z][a-z0-9+.-]*:|#|\/)/i.test(href)) {
      const match = inlineLink.exec(raw);
      assert(match, `Expected an inline Gallery link: ${raw}`);
      const at = match.indices[2][0] + (match[2].startsWith("<") ? 1 : 0);
      raw = raw.slice(0, at) + prefix + raw.slice(at);
    }
    return tokens ? raw.replace(text, () => tokens.map(render).join("")) : raw;
  }
  return inline.map(render).join("");
}

export function pages({ scenes, controls, note }) {
  const entries = Object.entries(scenes);
  const primary = entries.filter(([, scene]) => scene.heading);
  function figure([id, scene], prefix) {
    const path = `${prefix}assets/gallery/${id}.svg`;
    const alt = scene.alt.replace(/[\\[\]]/g, "\\$&");
    const image = `![${alt}](${path})`;
    const picture =
      id === "subagents"
        ? `<picture><source media="${narrowScreen}" srcset="${prefix}assets/gallery/subagents-narrow.svg">${image}</picture>`
        : image;
    return `[${picture}](${path})\n\n${prefixLinks(scene.caption, prefix)}`;
  }
  const intro = primary.map((entry) => figure(entry, "docs/")).join("\n\n");
  const pageValues = { ...controls, count: entries.length, note };
  const readme = `_${note}_\n\n${intro}\n\n${format(pageText.readme, pageValues)}`;
  const anchors = Object.fromEntries(
    entries
      .filter(([, scene]) => scene.title)
      .map(([id, scene]) => [
        id,
        (scene.section ?? scene.title)
          .trim()
          .toLowerCase()
          .replace(/[^\p{L}\p{N}_ -]/gu, "")
          .replaceAll(" ", "-"),
      ]),
  );
  let heading = "##";
  const figures = entries.map((entry) => {
    const [, { section, title }] = entry;
    if (section) heading = "###";
    const sectionTitle = section ? `## ${section}\n\n` : "";
    const viewTitle = title ? `${heading} ${title}\n\n` : "";
    return sectionTitle + viewTitle + figure(entry, "");
  });
  const gallery = `<!-- Generated by npm run gallery. Edit scenario.yaml or exhibit.yaml in scripts/gallery/, not this page. -->

${format(pageText.introduction, { ...pageValues, ...anchors })}

${figures.join("\n\n")}

${format(pageText.closing, { ...pageValues, ...anchors })}
`;
  return { readme, gallery };
}
