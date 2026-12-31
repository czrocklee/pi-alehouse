import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const self = fileURLToPath(import.meta.url);
// Source roots only: build output, dependencies and lockfiles are not ours.
const roots = ["docs", "examples", "packages", "scripts", "src", "test", ".github"];
const topLevel = [
  "AGENTS.md",
  "README.md",
  "THIRD_PARTY_NOTICES.md",
  "LICENSE",
  "package.json",
  "tsconfig.json",
  "eslint.config.mjs",
  ".gitignore",
  ".prettierignore",
];
const walk = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return walk(path);
    return entry.isFile() ? [path] : [];
  });

test("product source directories have canonical names", () => {
  const products = join(repo, "packages");
  assert(lstatSync(products).isDirectory(), "packages must be a real directory");
  const directories = readdirSync(products, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .map((entry) => {
      assert(entry.isDirectory(), `packages/${entry.name} must be a real directory`);
      return entry.name;
    });
  assert.deepEqual(directories.sort(), ["hearth", "joinery", "lantern", "steward"]);
});

// Words the glossary (docs/development/glossary.md) rules out for a concept that has one
// name. docs/plan holds untracked local notes.
const ruledOutTerms = [
  [/\bpreferences?\b/i, "settings (alehouse.yaml), panel appearance or preferred width"],
  [/\b(?:management|delegation) tools?\b/i, "parent tools"],
  [/\bagent tools\b/i, "parent tools"],
  [/\bchild tools\b/i, "communication tools"],
  [/\blifecycle notices?\b/i, "lifecycle events"],
  [/\bhost-built\b|\bhosted[ -]child\b/i, "host-bound child or child opener"],
  [/\bagent widget\b/i, "Subagents widget"],
  [/\busage (?:panel|view|table)s?\b/i, "Cost panel"],
  [/\bcache[- ]read share\b/i, "cache-hit rate"],
  [/\w*(?:Spend|SPEND)\w*|\bspend[A-Z_]\w*/, "usage (tokens and cost) or cost"],
  [
    /\b(?:agent_interrupt|modelTaskStatus|cancellation_source|CancellationSource|interrupted_by|INVALID_CANCEL_OPTIONS|INTERRUPT_REQUEST_LIMIT)\b/,
    "stop (agent_stop, stop_source, stopped_by, StopSource)",
  ],
  [
    /\b(?:AdmittedAgentConfig|AgentConfigSnapshot|HearthAgentConfig|SpawnAgentConfig|AgentToolConfig|effective_config|describeConfig|INVALID_EFFECTIVE_CONFIG|IMMUTABLE_CONFIG)\b/,
    "spec (AgentSpec, HearthAgentSpec, RunView.spec, describeSpec)",
  ],
  [/popover/i, "panel (or dock for the shared column)"],
  [/\b(?:model|difficulty) slots?\b/i, "slot"],
  [/\breasoning (?:rating|level)s?\b/i, "reasoning difficulty or thinking level"],
  [/\b(?:stock|ordinary) (?:child|children|delegation)\b/i, "plain child or plugin delegation"],
  [/\bworker presets?\b/i, "the role's preset"],
  [/\bcarry-?over\b/i, "session handoff"],
  [/\bmain (?:model|agent)\b/i, "parent model (Lantern alone says main session)"],
  [/\bparent agents?\b/i, "parent"],
  [
    /human(?![- ](?:approval|acceptance|validation|checks|interaction|acknowledgement|terminal acceptance|UI acceptance))/i,
    "user (human only for manual acceptance or approval)",
  ],
];

test("words the glossary rules out name no concept", () => {
  const glossary = join(repo, "docs", "development", "glossary.md");
  const files = [
    ...roots
      .map((root) => join(repo, root))
      .filter((root) => existsSync(root))
      .flatMap(walk),
    ...topLevel.map((name) => join(repo, name)).filter((path) => existsSync(path)),
  ].filter(
    (path) =>
      path !== self &&
      path !== glossary &&
      !relative(repo, path).startsWith(join("docs", "plan")) &&
      !path.endsWith(".svg"),
  );
  assert(files.length > 100, "the scan must cover the source tree");
  const offenders = files.flatMap((path) => {
    const lantern = /^(?:packages|test)[\\/]lantern[\\/]/.test(relative(repo, path));
    return readFileSync(path, "utf8")
      .split("\n")
      .flatMap((line, index) =>
        ruledOutTerms.flatMap(([pattern, use]) =>
          pattern.test(line) && !(lantern && use.startsWith("parent model"))
            ? [`${relative(repo, path)}:${index + 1}: use ${use}: ${line.trim().slice(0, 100)}`]
            : [],
        ),
      );
  });
  assert.deepEqual(offenders, [], "Follow docs/development/glossary.md.");
});
