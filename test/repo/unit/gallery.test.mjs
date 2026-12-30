import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { marked } from "marked";
import { parse, stringify } from "yaml";
import { prefixLinks } from "../../../scripts/gallery/exhibit.mjs";
import { terminal } from "../../../scripts/gallery/terminal.mjs";

const repo = resolve(import.meta.dirname, "../../..");
const images = "docs/assets/gallery";
const revision = "ab".repeat(20);
const text = (dir, name) => readFileSync(join(dir, name), "utf8");
const scenarioPath = "scripts/gallery/scenario.yaml";
const exhibitPath = "scripts/gallery/exhibit.yaml";
const scenario = parse(text(repo, scenarioPath));
const defaults = parse(text(repo, "packages/steward/defaults.yaml")).delegation;
const { lead, waiting, queued, busy, done } = scenario.agents;

function decoded(value) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

// Inspect the painted text, not titles or descriptions that can survive a blank frame.
function painted(svg) {
  return Array.from(svg.matchAll(/<text [^>]*>([^<]+)<\/text>/g), ([, value]) => decoded(value))
    .join(" ")
    .replace(/\s+/g, " ");
}
const frame = (id) => painted(text(repo, `${images}/${id}.svg`));

function run(cwd, ...args) {
  const result = spawnSync(process.execPath, ["scripts/gallery/index.mjs", ...args], {
    cwd,
    env: { PATH: process.env.PATH, HOME: cwd, TERM: "dumb", NO_COLOR: "1", PI_OFFLINE: "1" },
    encoding: "utf8",
  });
  assert.ifError(result.error);
  return result;
}

test("the README, gallery and artwork match the current UI", () => {
  const check = run(repo, "--check");
  assert.equal(check.status, 0, check.stderr);
  const gallery = marked.parse(text(repo, "docs/gallery.md"));
  for (const name of readdirSync(join(repo, images)).filter((name) => name.endsWith(".svg"))) {
    assert(
      gallery.includes(`src="assets/gallery/${name}"`) ||
        gallery.includes(`srcset="assets/gallery/${name}"`),
      name,
    );
    const svg = text(repo, `${images}/${name}`);
    assert.match(svg, /<desc>Controlled UI render[^<]*<\/desc>/);
    assert.doesNotMatch(svg, /<script|<foreignObject|href=|file:\/\/|\/home\/|\/tmp\/|\burl\(/i);
  }
  const jumps = Array.from(gallery.matchAll(/href="#([^"]*)"/g), ([, name]) => name);
  assert(jumps.length > 0, "link to views from the introduction");
  for (const name of jumps)
    assert.equal(gallery.split(`<a name="${name}"></a>`).length, 2, `#${name} needs one target`);
});

test("Pages requires exactly one full lowercase commit SHA", () => {
  const invalid = [[], ["abc1234"], [revision.toUpperCase()], ["z".repeat(40)], [revision, "x"]];
  for (const args of invalid) {
    const { status, stderr, stdout } = run(repo, "--pages", ...args);
    assert.equal(status, 1, `unexpectedly accepted --pages ${args.join(" ")}`);
    assert.match(stderr, /Usage:/);
    assert.equal(stdout.length, 0);
  }
});

test("Pages emits standalone HTML with links to the matching revision", () => {
  const { status, stderr, stdout } = run(repo, "--pages", revision);
  assert.equal(status, 0, stderr);
  assert(stdout.startsWith("<!doctype html>\n") && stdout.trimEnd().endsWith("</html>"));
  const repository = "https://github.com/czrocklee/pi-alehouse";
  const docs = `${repository}/blob/${revision}/docs/`;
  const footer = stdout.match(/<footer>(.*?)<\/footer>/s)?.[1];
  assert(footer?.includes(`href="${repository}"`));
  assert(footer.includes(`href="${docs}products.md#pack-and-install-locally"`));
  assert(stdout.includes(`href="${docs}interface.md#delegation-panel"`));
  assert(stdout.includes('href="#stats"'));
  assert.equal(stdout.match(/<h1\b/g)?.length, 1);
  for (const [, id, content] of stdout.matchAll(/<section id="([^"]+)">(.*?)<\/section>/gs))
    assert.match(content, /^<h2\b[^>]*>[^<]+<\/h2>/, `${id} needs a native heading`);
  for (const [, href] of stdout.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g)) {
    assert(href.startsWith("#") || href === repository || href.startsWith(docs), href);
  }
  assert(stdout.includes('src="data:image/svg+xml;base64,'));
  assert(!stdout.includes("<script"));
  const icon = stdout.match(/<link rel="icon"[^>]*href="data:image\/svg\+xml;base64,([^"]+)"/);
  assert(icon && Buffer.from(icon[1], "base64").toString().includes("<path "));
});

test("narrow screens show the same five tasks and link to the full Subagents table", () => {
  for (const [file, prefix] of [
    ["README.md", "docs/"],
    ["docs/gallery.md", ""],
  ]) {
    const html = marked.parse(text(repo, file));
    const base = `${prefix}assets/gallery/subagents`;
    assert(html.includes(`<a href="${base}.svg"><picture><source media="(max-width:`));
    assert(html.includes(`srcset="${base}-narrow.svg"><img src="${base}.svg"`));
  }
  const narrow = frame("subagents-narrow");
  assert.doesNotMatch(narrow, /…/);
  assert(narrow.includes(`reading ${scenario.activeFile}`));
  assert(narrow.includes(`searching ${scenario.search}`));
  for (const { name, description } of Object.values(scenario.agents)) {
    assert(narrow.includes(name) && narrow.includes(description), description);
  }
  assert(frame("subagents").includes("Run (Total) Time Task"));
});

function checkSlot(view, id, { model, effort }) {
  assert(
    view.includes(`▸ ${id} ${model.replace("/", "/ ")} ‹ ${effort} ›`),
    `expected ${id} selected`,
  );
}

test("all five routes in the selected preset reach the expanded roster", () => {
  const cover = frame("delegation");
  assert(cover.includes(`Slots · ${scenario.preset} settings default`));
  assert(frame("footer").includes(`${scenario.mode ?? defaults.mode}/${scenario.preset}`));
  const slots = [...cover.matchAll(/(d[1-5]) (\S+\/) (\S+) (\w+)/g)];
  assert.deepEqual(
    slots.map(([, slot]) => slot),
    ["d5", "d4", "d3", "d2", "d1"],
  );
  const roster = frame("subagents");
  const slot = frame("slot");
  checkSlot(slot, "d4", scenario.slots.d4);
  assert(slot.includes("←→ effort"));
  const agents = { d1: busy, d2: done, d3: waiting, d4: lead, d5: queued };
  const runs = frame("runs");
  for (const [, slot, provider, model, effort] of slots) {
    assert.equal(provider + model, scenario.slots[slot].model);
    assert.equal(effort, scenario.slots[slot].effort);
    const agent = agents[slot];
    assert(
      roster.includes(`${agent.name} ${agent.role}/${slot} ${model}/${effort} `),
      `${slot} should match the preset`,
    );
    assert(
      runs.includes(`${agent.name} #${agent === lead ? 2 : 1} ${agent.description}`),
      `${slot} should show the assigned task`,
    );
  }
});

test("the published Stats tables keep their width and the footer agrees with Context and Cost", () => {
  assert.match(frame("stats"), /Model Req .*Reported cost Main .*Attached sources/);
  const width = (id) => /<svg [^>]*width="(\d+)"/.exec(text(repo, `${images}/${id}.svg`))[1];
  assert.equal(width("stats"), width("tools"));
  const context = frame("context");
  const usage = /\S+\/\S+ \d+%/.exec(context)?.[0];
  const footer = frame("footer");
  assert(context.includes("Effective system prompt") && usage && footer.includes(usage));
  const total = /Total .* (\$\d+\.\d+)/.exec(frame("cost"))?.[1];
  assert(total && footer.includes(total), "show the same total cost in both views");
});

function expandedRead(detail) {
  const read = /read (\S+) :\d+-\d+ (.+?) From user /.exec(detail);
  assert(read, "show the completed read and its contents before the user steer");
  return { path: read[1], excerpt: read[2] };
}

function checkDraft(view, { agents, transcript: { draft } }) {
  assert(
    draft.trim() &&
      view.includes(`Steer ${agents.lead.name} #2 Enter send · Esc discard › ${draft}`),
    "show the unsent draft on task #2",
  );
}

function checkQuestion(view, { agents: { waiting }, transcript: { question } }) {
  assert(view.includes(`${waiting.name} (${waiting.role}/d3) · #1 ${waiting.description}`));
  assert(view.includes(`Question to parent ${question} Question recorded.`));
  assert(view.includes("needs answer"));
  assert.doesNotMatch(view, /…/, "show the question and the full route");
}

function checkQueue(view, { agents: { queued, busy } }) {
  assert(view.includes(`${queued.name} (${queued.role}/d5) · #1 ${queued.description}`));
  assert(view.includes("execution not started"));
  assert(view.includes(`queue waiting for dependencies depends ${busy.name} #1`));
}

test("the transcript shows the test, user steer and receipt on the right task", () => {
  const roster = frame("subagents");
  const detail = frame("detail");
  const { name, role, description } = lead;
  const route = /\/d4 (\S+\/\w+) /.exec(roster)?.[1];
  assert(
    route && detail.includes(`${name} (${role}/d4) · #2 ${description}`),
    "open the lead's second task",
  );
  for (const id of ["detail", "draft", "runs", "result"]) {
    assert(frame(id).includes(route), `${id}: keep the model and effort visible`);
  }
  assert(roster.includes(description), "show the full task title");
  const path = /reading (\S+)/.exec(roster)?.[1];
  assert(path && detail.includes(path), "the active read should also appear on the tool card");
  assert.match(frame("review"), /Tab choose Save · Enter\/Esc cancel/);
  assert.match(frame("info"), /slot d4 .*fixed at creation/);
  assert(detail.includes(`From parent ${scenario.transcript.parent} read `));
  assert(
    detail.includes(
      `From user ${scenario.transcript.user} Update to parent ${scenario.transcript.update} Task #2, Update #1 queued`,
    ),
  );
  assert(frame("draft").includes(`From user ${scenario.transcript.user}`));
  checkDraft(frame("draft"), scenario);
  checkQuestion(frame("ask"), scenario);
  checkQueue(frame("queue"), scenario);
  assert.match(
    frame("tools"),
    /agent_spawn 5 .*agent_run 1 .*Attached sources .*tell_parent 1 .*ask_parent 1/,
  );
  assert(frame("runs").includes(`${name} #1`));
  const { path: testFile } = expandedRead(detail);
  const result = frame("result");
  assert(result.includes(`${name} #1`) && result.includes(testFile));
  assert(!result.includes("From parent"), "a retained result isn't a transcript");
});

function previewTabs(html, name) {
  const tabs = [];
  for (const part of html.split("</figure>")) {
    const radio = part.match(/<input\b[^>]*\btype="radio"[^>]*>/)?.[0];
    if (!radio?.includes(`name="${name}"`)) continue;
    const label = decoded(radio.match(/value="([^"]+)"/)[1]);
    const data = part.match(/src="data:image\/svg\+xml;base64,([^"]+)"/)[1];
    const svg = Buffer.from(data, "base64").toString();
    tabs.push({ label, checked: /\schecked[\s>]/.test(radio), svg, text: painted(svg) });
  }
  return tabs;
}

function checkLanternTabs(html) {
  const stats = previewTabs(html, "stats");
  const context = previewTabs(html, "context");
  assert.deepEqual(
    stats.map((tab) => tab.label),
    ["1 · Overview", "2 · Models", "3 · Tools"],
  );
  assert.deepEqual(
    context.map((tab) => tab.label),
    ["All", "System", "Summary", "Messages", "Tools"],
  );
  for (const tabs of [stats, context]) {
    assert.deepEqual(
      tabs.filter((tab) => tab.checked),
      [tabs[0]],
    );
    for (const { label, svg } of tabs) {
      const active = /text-decoration="underline"[^>]*>([^<]+)<\/text>/.exec(svg)?.[1];
      assert.equal(active, label.replace(/^\d+ · /, ""));
    }
  }
  assert.match(stats[0].text, /Busy .*Open connections .*Last event/);
  assert.match(stats[1].text, /Model Req .*Reported cost/);
  assert.match(stats[2].text, /Tool Calls .*agent_spawn/);
  const rows = [
    "Effective system prompt",
    "Compaction summary",
    "Assistant text",
    "tool-call",
    "tool-result",
  ];
  assert.deepEqual(
    context.map(({ text }) => rows.filter((row) => text.includes(row))),
    [rows, [rows[0]], [rows[1]], [rows[2]], rows.slice(3)],
  );
}

test("YAML edits reach every gallery output; checking drift never repairs it", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gallery test π-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of ["node_modules", "test", "packages", "src"])
    symlinkSync(join(repo, path), join(dir, path), "dir");
  for (const path of ["scripts/gallery", "scripts/checks/ui-fixture.mjs"])
    cpSync(join(repo, path), join(dir, path), { recursive: true });
  const before = "Keep this heading\n<!-- gallery:start -->";
  const after = "<!-- gallery:end -->\nKeep this link\n";
  writeFileSync(join(dir, "README.md"), `${before}\nold\n${after}`);
  const edited = parse(text(dir, scenarioPath));
  edited.mode = "manual";
  edited.parentModel = "xai/grok-4.7";
  edited.parentEffort = "high";
  edited.slots.d4 = { model: "zai/glm-5.3", effort: "high" };
  edited.slots.d1 = { model: "openrouter/z-ai/glm-5.3", effort: "high" };
  edited.slots = Object.fromEntries(Object.entries(edited.slots).toReversed());
  edited.modelLabels = { ...edited.modelLabels, [edited.slots.d1.model]: "GLM via R" };
  edited.earlier = "Find the first message";
  const agent = edited.agents.lead;
  agent.name = "fir";
  agent.description = "Check message order";
  edited.transcript.parent = "Which panel receives the next key?";
  edited.transcript.draft = "Please verify the message order.";
  edited.transcript.question = "Should I click the footer before resizing?";
  edited.agents.busy.name = "yew";
  writeFileSync(join(dir, scenarioPath), stringify(edited));

  const exhibit = parse(text(dir, exhibitPath));
  const { detail, draft, ask, queue } = exhibit.views;
  exhibit.views.delegation.caption = "{delegationKey} · {mode}: {guideline}";
  // GitHub would derive the same heading anchor from both titles.
  draft.title = "What changed?";
  ask.title = "What changed!";
  for (const id of ["detail", "draft", "ask", "queue"]) exhibit.views[id].tab = `Preview ${id}`;
  detail.heading.title = 'Listen "in" & learn.';
  detail.alt = "Read [the test] with {lead}.";
  exhibit.pages.closing = "Explore all {count} views.";
  detail.caption = "Inspect **both messages** from {lead}.";
  exhibit.preview.folded.tab = 'Fold "read" & compare';
  writeFileSync(join(dir, exhibitPath), stringify(exhibit));

  const build = run(dir);
  assert.equal(build.status, 0, build.stderr);
  const readme = text(dir, "README.md");
  assert(readme.startsWith(before) && readme.endsWith(after));
  assert.match(readme, /delegation\.svg[\s\S]+subagents\.svg[\s\S]+detail\.svg/);
  const caption = `Inspect **both messages** from ${agent.name}.`;
  assert(readme.includes(caption));
  assert(readme.includes(`![Read \\[the test\\] with ${agent.name}.]`));
  const coverSvg = text(dir, `${images}/delegation.svg`);
  const cover = painted(coverSvg);
  assert.match(coverSvg, /<g class="mark"[^>]*><text [^>]*>d4<\/text>/);
  assert.match(coverSvg, /<text [^>]*class="mark">glm-5\.3<\/text>/);
  assert(cover.includes("GLM via R"));
  assert.match(readme, /d5: .*; d4: .*; d3: .*; d2: .*; d1: /);
  assert(cover.includes("d1 openrouter/ z-ai/glm-5.3 high"));
  const stats = painted(text(dir, `${images}/stats.svg`));
  assert.match(stats, /Main xai\/ grok-4\.7 .*Attached sources .*zai\/ glm-5\.3/);
  assert(stats.includes("openrouter/ z-ai/glm-5.3"));
  // Only the lead uses this model, so this row must account for exactly its two Runs.
  const cost = painted(text(dir, `${images}/cost.svg`));
  assert(cost.includes(" glm-5.3 71k 86.0% 2.3k $0.210 "));
  const shortcut = /(\S+\+\S+) \/ Fullscreen Pi/.exec(cover)?.[1];
  assert(shortcut && readme.includes(`${shortcut} · Manual: ${defaults.modes.manual.guideline}`));
  assert(cover.includes("● Manual"));
  assert(painted(text(dir, `${images}/footer.svg`)).includes(`manual/${edited.preset}`));
  const gallery = text(dir, "docs/gallery.md");
  assert(gallery.includes(caption));
  assert(gallery.includes(edited.transcript.draft));
  assert(gallery.includes(edited.earlier));
  assert(gallery.includes("(#gallery-view-ask)"));
  assert(gallery.includes('<a name="gallery-view-ask"></a>\n\n## What changed!\n'));
  assert(gallery.trimEnd().endsWith(`Explore all ${Object.keys(exhibit.views).length} views.`));
  const svg = text(dir, `${images}/detail.svg`);
  assert.match(svg, /Listen (?:"in"|&quot;in&quot;) &amp; learn\./);
  const task = `${agent.name} (${agent.role}/d4) · #2 ${agent.description}`;
  assert(painted(svg).includes(task));
  assert(painted(svg).includes(edited.transcript.parent));
  const html = text(dir, "artifacts/gallery.html");
  assert(html.includes('href="../docs/interface.md#subagents-widget"'));
  assert(!html.includes("<footer>"));
  assert(html.includes(`Inspect <strong>both messages</strong> from ${agent.name}.`));
  assert(html.includes('value="Fold &quot;read&quot; &amp; compare"'));
  const [preset, ...picks] = previewTabs(html, "delegation");
  assert.equal(preset.text, cover);
  assert.deepEqual(
    picks.map(({ label }) => label),
    ["d1", "d2", "d3", "d4", "d5"],
  );
  for (const { label, text } of picks) checkSlot(text, label, edited.slots[label]);
  const roster = html.match(/<section id="subagents">(.*?)<\/section>/s)[1];
  for (const view of ["subagents", "subagents-narrow"]) {
    const svg = text(dir, `${images}/${view}.svg`);
    assert(roster.includes(Buffer.from(svg).toString("base64")));
  }
  checkLanternTabs(html);
  const views = new Map(previewTabs(html, "detail").map(({ label, text }) => [label, text]));
  assert.deepEqual(
    [...views.keys()],
    [detail.tab, exhibit.preview.folded.tab, draft.tab, ask.tab, queue.tab],
  );
  const transcript = views.get(detail.tab);
  assert.equal(transcript, painted(svg));
  const { path, excerpt } = expandedRead(transcript);
  const folded = views.get(exhibit.preview.folded.tab);
  assert(folded.includes(`read ${path}`) && !folded.includes(excerpt));
  assert.match(folded, /From user .*Update to parent .*read \S+/);
  checkDraft(views.get(draft.tab), edited);
  checkQuestion(views.get(ask.tab), edited);
  checkQueue(views.get(queue.tab), edited);
  assert.doesNotMatch(html, /<script|<img[^>]+src="(?!data:image\/svg\+xml;base64,)/);
  checkDrift(dir, readme.replace(caption, "old caption"));
});

function checkDrift(dir, staleReadme) {
  const stale = {
    "README.md": staleReadme,
    "docs/gallery.md": "old page",
    [`${images}/subagents.svg`]: "old image",
  };
  for (const [path, value] of Object.entries(stale)) writeFileSync(join(dir, path), value);
  rmSync(join(dir, "artifacts/gallery.html"));
  for (const args of [["--check"], ["--pages", revision]]) {
    const check = run(dir, ...args);
    assert.equal(check.status, 1, args[0]);
    assert.equal(check.stdout.length, 0, `${args[0]} must emit nothing on drift`);
    assert.match(check.stderr, /Run npm run gallery/);
    assert.doesNotMatch(check.stderr, /detail\.svg/);
    for (const [path, value] of Object.entries(stale)) {
      assert(check.stderr.includes(path), `unreported drift: ${path}`);
      assert.equal(text(dir, path), value);
    }
    assert(!existsSync(join(dir, "artifacts/gallery.html")));
  }
  // An update must refuse someone else's page before it writes any of the stale files.
  const page = "artifacts/gallery.html";
  writeFileSync(join(dir, page), "my own page");
  const update = run(dir);
  assert.equal(update.status, 1);
  assert.match(update.stderr, /Refusing to replace unrelated artifacts\/gallery\.html/);
  for (const [path, value] of Object.entries({ ...stale, [page]: "my own page" }))
    assert.equal(text(dir, path), value, path);
}

test("only relative caption links need a document prefix", () => {
  const literal = "`[mode](value)` [b](https://example.invalid) [c](#y) [d](/z)";
  const links = `${literal} **[Runs](<interface.md#runs>)** [mode](value)`;
  assert.equal(prefixLinks(links, ""), links);
  assert.equal(
    prefixLinks(links, "docs/"),
    `${literal} **[Runs](<docs/interface.md#runs>)** [mode](docs/value)`,
  );
  const html = marked.parseInline(prefixLinks(links, "../docs/"));
  assert(html.includes('<a href="../docs/interface.md#runs">Runs</a>'));
  assert(html.includes("<code>[mode](value)</code>"));
});

test("captions reject images and raw HTML but allow both as inline code", () => {
  const nested = String.raw`[![\[ok\]](img.svg)](guide.md)`;
  const code = "`![ok](img.svg)` and `<img>`";
  for (const prefix of ["", "docs/", "../docs/"]) {
    for (const caption of ["![ok](img.svg)", nested, "**<em>text</em>**"]) {
      assert.throws(() => prefixLinks(caption, prefix), /images or raw HTML/, caption);
    }
    assert.equal(prefixLinks(code, prefix), code);
  }
});

test("SVG padding fixes column positions without stretching text or dropping underlines", () => {
  const { body } = terminal([" left    right \x1b[4m pad \x1b[24m"]);
  assert.match(body, /<text x="12" [^>]*textLength="48"[^>]*>left<\/text>/);
  assert.match(body, /<text x="108" [^>]*textLength="60"[^>]*>right<\/text>/);
  assert.match(body, /<text x="180" [^>]*text-decoration="underline"[^>]*> pad <\/text>/);
  const bars = terminal(["▎  \x1b[38;5;2m█░░\x1b[39m  ┃"]);
  assert.doesNotMatch(bars.body, /[▎█░┃]/);
  assert.match(bars.body, /<rect x="0" width="3" height="26"/);
  assert.match(bars.body, /<rect x="36" width="12" height="26" fill="#a5c261"/);
  assert.match(bars.body, /<path d="M48 [^"]+" stroke="#a5c261"[^>]*stroke-dasharray=/);
  assert.match(bars.body, /<path transform="translate\(96\)" d="M6 0V26"/);
});

test("gallery SVG preserves cell offsets and rejects untrusted terminal controls", () => {
  const { body } = terminal(["<&>\x1b[38;5;6mOK\x1b[39m"]);
  assert.match(body, /&lt;&amp;&gt;<\/text><text x="36"[^>]*>OK<\/text>/);
  const shaded = terminal(["\x1b[48;5;0m \x1b[38;5;21mhi\x1b[39m ─█\x1b[49m"]).body;
  assert.match(shaded, /<rect x="0" width="12" height="26" fill="#2d2d2d"/, "paint color 0");
  const dark = /@media\(prefers-color-scheme:dark\)\{(.*?\})\}/.exec(shaded)[1];
  const used = Array.from(shaded.matchAll(/ (fill|stroke)="#\w+" class="(\w+)"/g));
  assert.deepEqual([...new Set(used.map(([, , name]) => name))].sort(), ["f0", "f21", "f7", "s7"]);
  for (const [, property, name] of used) assert(dark.includes(`.${name}{${property}:#`), name);
  assert.throws(
    () => terminal(["\x1b]8;;https://example.invalid\x07title\x1b]8;;\x07"]),
    /Unexpected terminal escape/,
  );
  assert.throws(() => terminal(["left\u202eright"]), /Unexpected control/);
});
