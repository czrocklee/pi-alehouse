import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";
import {
  allowsStewardExternal,
  allowsStewardLocalEdge,
  stewardModules,
  stewardSiblingSourceEntries,
} from "../../../scripts/checks/steward-artifact.mjs";

const hearth = "packages/hearth";
const hearthCore = `${hearth}/core`;
const steward = "packages/steward";
const joinery = "packages/joinery";
const joineryInternal = `${joinery}/internal`;
const sharedArea = "src/shared";
const runtimeArea = `${steward}/runtime`;
const uiArea = `${steward}/ui`;
const presentationAreas = [`${steward}/presentation`, `${hearth}/presentation`];
const sourceDirectory = (area) => new URL(`../../../${area}/`, import.meta.url);
const shared = sourceDirectory(sharedArea);
const files = (directory, suffix) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory())
      return files(new URL(`${entry.name}/`, directory), suffix).map(
        (name) => `${entry.name}/${name}`,
      );
    return entry.isFile() && entry.name.endsWith(suffix) ? [entry.name] : [];
  });
const relative = (specifier) => specifier.startsWith("./") || specifier.startsWith("../");
const localTarget = (area, name, specifier) =>
  relative(specifier) ? posix.join(area, posix.dirname(name), specifier) : undefined;
const inArea = (target, area) => target === area || !!target?.startsWith(`${area}/`);
const dependencies = (text, name = "boundary.ts", { literalImportsOnly = false } = {}) => {
  const parsed = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  assert.equal(parsed.parseDiagnostics.length, 0, "boundary inputs must parse");
  if (literalImportsOnly)
    assert(
      !parsed.referencedFiles.length &&
        !parsed.typeReferenceDirectives.length &&
        !parsed.libReferenceDirectives.length,
      `${name}: unexpected triple-slash reference`,
    );
  const edges = [];
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      const importing = ts.isImportDeclaration(node);
      const clause = importing ? node.importClause : node;
      const bindings = importing ? clause?.namedBindings : node.exportClause;
      const named = bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings));
      const elements = named ? [...bindings.elements] : [];
      const defaultImport = importing && !!clause?.name;
      edges.push({
        specifier: node.moduleSpecifier.text,
        typeOnly:
          !!clause?.isTypeOnly ||
          (!defaultImport &&
            elements.length > 0 &&
            elements.every((binding) => binding.isTypeOnly)),
        // Namespace/default imports and star/namespace exports hide which SDK
        // members are being made available. Require explicit named SDK edges.
        broad: !!defaultImport || !named,
        directNamedImport:
          importing && !!named && elements.every((binding) => !binding.propertyName),
        names: elements.map((binding) => (binding.propertyName ?? binding.name).text),
        typeNames: elements
          .filter((binding) => clause.isTypeOnly || binding.isTypeOnly)
          .map((binding) => (binding.propertyName ?? binding.name).text),
      });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      assert(!literalImportsOnly, `${name}: unexpected CommonJS import`);
      edges.push({
        specifier: node.moduleReference.expression.text,
        typeOnly: node.isTypeOnly,
        broad: true,
        names: [],
      });
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteralLike(argument)) {
        edges.push({
          specifier: argument.text,
          typeOnly: false,
          broad: true,
          names: [],
        });
      } else assert(!literalImportsOnly, `${name}: cannot audit a computed import`);
    } else if (
      literalImportsOnly &&
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require"
    ) {
      assert.fail(`${name}: unexpected CommonJS require`);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      let member = node.qualifier;
      while (member && ts.isQualifiedName(member)) member = member.left;
      edges.push({
        specifier: node.argument.literal.text,
        typeOnly: true,
        broad: !member,
        names: member ? [member.text] : [],
      });
    }
    ts.forEachChild(node, visit);
    for (const doc of node.jsDoc ?? []) visit(doc);
  };
  visit(parsed);
  return edges;
};
const imports = (file, options) => dependencies(readFileSync(file, "utf8"), file.pathname, options);
const strictImports = { literalImportsOnly: true };
const sessionOwners = new Set([
  "AgentSession",
  "SessionManager",
  "createAgentSession",
  "DefaultResourceLoader",
  "default",
]);
const assertUiDependencies = (edges, name) => {
  for (const edge of edges) {
    if (inArea(localTarget(uiArea, name, edge.specifier), runtimeArea)) {
      assert(edge.typeOnly, `${name}: runtime observations must be a type-only dependency`);
    }
    if (edge.specifier === "@earendil-works/pi-coding-agent") {
      assert(!edge.broad, `${name}: SDK dependencies must name their members explicitly`);
      for (const imported of edge.names)
        assert(!sessionOwners.has(imported), `${name} must not own ${imported}`);
    }
  }
};

const importsPromiseBrand = ({ specifier, directNamedImport, broad, typeOnly, names }) =>
  specifier === "node:util/types" &&
  directNamedImport &&
  !broad &&
  !typeOnly &&
  names.length === 1 &&
  names[0] === "isPromise";

const assertHearthDependencies = (edges, name) => {
  for (const edge of edges) {
    const { specifier } = edge;
    assert(
      inArea(localTarget(hearthCore, name, specifier), hearthCore) ||
        ["node:crypto", "node:path"].includes(specifier) ||
        (name === "discard-async-result.ts" && importsPromiseBrand(edge)),
      `${name} must use Hearth ports rather than import ${specifier}`,
    );
  }
};
// The runtime adapts Pi for the core: Hearth sources, the usage protocol Lantern
// reads, Node built-ins and its declared host peers. No product, settings or UI.
const hearthPeers = [
  "@earendil-works/pi-ai",
  "@earendil-works/pi-coding-agent",
  "typebox",
  "typebox/value",
];
const assertHearthRuntimeDependencies = (edges, name) => {
  for (const { specifier } of edges) {
    const target = localTarget(hearth, name, specifier);
    assert(
      target
        ? inArea(target, hearth) || target === `${sharedArea}/usage-attribution.mjs`
        : specifier.startsWith("node:") || hearthPeers.includes(specifier),
      `${hearth}/${name}: unexpected Hearth runtime dependency ${specifier}`,
    );
  }
};
const assertRuntimeDependencies = (edges, name) => {
  for (const { specifier } of edges) {
    const target = localTarget(runtimeArea, name, specifier) ?? specifier;
    assert(
      ![uiArea, joinery, joineryPackage].some((area) => inArea(target, area)),
      `${name}: runtime must not import UI modules; shared contracts belong in routing or presentation`,
    );
  }
};
const assertPresentationDependencies = (edges, name, area = presentationAreas[0]) => {
  for (const edge of edges) {
    if (inArea(localTarget(area, name, edge.specifier), area)) continue;
    if (
      area === `${steward}/presentation` &&
      name === "observe-display.ts" &&
      importsPromiseBrand(edge)
    )
      continue;
    assert.equal(edge.specifier, "@earendil-works/pi-tui", `${name}: unexpected dependency`);
    assert(!edge.broad, `${name}: presentation must name its TUI dependency`);
    assert.deepEqual(edge.names, ["stripTerminalSequences"]);
  }
};

test("source discovery includes nested files without following directory symlinks", () => {
  const directory = mkdtempSync(join(tmpdir(), "alehouse-boundaries-"));
  try {
    mkdirSync(join(directory, "nested"));
    symlinkSync("nested", join(directory, "linked"), "dir");
    writeFileSync(join(directory, "nested", "leaf.ts"), "export {};\n");
    writeFileSync(join(directory, "ignored.mjs"), "export {};\n");
    assert.deepEqual(files(pathToFileURL(`${directory}/`), ".ts"), ["nested/leaf.ts"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("nested source paths cannot hide cross-layer dependencies", () => {
  const nested = "nested/a.ts";
  assertHearthDependencies(dependencies('import "../result-text.ts";'), nested);
  for (const specifier of [
    "../../runtime/agent-session.ts",
    "../../tools/parent-tools.ts",
    "../../../steward/ui/agent-detail-layout.ts",
    "../../../../src/shared/usage-attribution.mjs",
  ])
    assert.throws(
      () => assertHearthDependencies(dependencies(`import "${specifier}";`), nested),
      assert.AssertionError,
    );
  assert.throws(() =>
    assertUiDependencies(dependencies('import "../../runtime/agent-session.ts";'), nested),
  );
  assert.throws(() =>
    assertPresentationDependencies(dependencies('import "../ui/text.ts";'), "a.ts"),
  );
});

function assertHearthSource(source) {
  const names = files(source, ".ts");
  assert(names.includes("owner-controller.ts"));
  for (const name of names)
    assertHearthDependencies(imports(new URL(name, source), strictImports), name);
}

test("Hearth's core stays independent of the SDK, its runtime and UI", () => {
  assertHearthSource(sourceDirectory(hearthCore));
});

test("Hearth's runtime uses only Hearth, its usage protocol and its Pi peers", () => {
  const source = sourceDirectory(hearth);
  const names = files(source, ".ts").filter((name) => !name.startsWith("core/"));
  for (const leaf of ["index.ts", "runtime/session.ts", "tools/parent-tools.ts"])
    assert(names.includes(leaf), leaf);
  for (const name of names)
    assertHearthRuntimeDependencies(imports(new URL(name, source), strictImports), name);
});

test("Hearth's runtime rejects product, settings, UI and undeclared package edges", () => {
  for (const specifier of [
    "../../steward/router.ts",
    "../../../src/settings/layers.ts",
    "../../../src/shared/settings-files.mjs",
    "../../joinery/controls.ts",
    "@pi-alehouse/joinery",
    "@pi-alehouse/steward/host",
    "@earendil-works/pi-tui",
    "yaml",
  ])
    assert.throws(
      () => assertHearthRuntimeDependencies(dependencies(`import "${specifier}";`), "runtime/a.ts"),
      /unexpected Hearth runtime dependency/,
    );
});

test("the Hearth source walk rejects computed imports in nested modules", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "alehouse-hearth-boundaries-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, "nested"));
  writeFileSync(join(directory, "owner-controller.ts"), "export {};\n");
  writeFileSync(
    join(directory, "nested", "leaf.ts"),
    "export const load = (path: string) => import(path);\n",
  );
  assert.throws(
    () => assertHearthSource(pathToFileURL(`${directory}/`)),
    /nested\/leaf\.ts: cannot audit a computed import/,
  );
});

test("Hearth rejects SDK dependencies in runtime and type-only AST edges", () => {
  for (const declaration of [
    'import type { AgentSession } from "@earendil-works/pi-coding-agent";',
    'export type Theme = import("@earendil-works/pi-tui").Theme;',
    'const load = () => import("@earendil-works/pi-ai");',
    'import { Type } from "typebox";',
  ])
    assert.throws(
      () => assertHearthDependencies(dependencies(declaration), "fixture.ts"),
      assert.AssertionError,
    );
});

for (const [leaf, check, refusal] of [
  ["discard-async-result.ts", assertHearthDependencies, /must use Hearth ports/],
  ["observe-display.ts", assertPresentationDependencies, /unexpected dependency/],
]) {
  test(`only ${leaf} may import the native Promise brand in its layer`, () => {
    const brand = 'import { isPromise } from "node:util/types";';
    check(dependencies(brand), leaf);
    for (const [text, name] of [
      [brand, "observation-scheduler.ts"],
      [brand, `nested/${leaf}`],
      ['import { types } from "node:util";', leaf],
      ['import { readFileSync } from "node:fs";', leaf],
      ['import { isProxy } from "node:util/types";', leaf],
      ['import { isPromise, isProxy } from "node:util/types";', leaf],
      ['import { isPromise as native } from "node:util/types";', leaf],
      ['import type { isPromise } from "node:util/types";', leaf],
      ['import util, { isPromise } from "node:util/types";', leaf],
      ['import * as util from "node:util/types";', leaf],
      ['import "node:util/types";', leaf],
      ['import util = require("node:util/types");', leaf],
      ['const load = () => import("node:util/types");', leaf],
      ['export { isPromise } from "node:util/types";', leaf],
    ])
      assert.throws(() => check(dependencies(text), name), refusal);
  });
}

test("runtime does not depend on UI modules, even for types", () => {
  const runtime = sourceDirectory(runtimeArea);
  for (const name of files(runtime, ".ts"))
    assertRuntimeDependencies(imports(new URL(name, runtime)), name);
});

test("shared orchestration presentation leaves cannot acquire lifecycle or UI ownership", () => {
  for (const area of presentationAreas) {
    const presentation = sourceDirectory(area);
    for (const name of files(presentation, ".ts"))
      assertPresentationDependencies(imports(new URL(name, presentation)), name, area);
  }
});

test("UI reads runtime observations without constructing SDK sessions or runtime owners", () => {
  const ui = sourceDirectory(uiArea);
  for (const name of files(ui, ".ts")) assertUiDependencies(imports(new URL(name, ui)), name);
});

const sdk = '"@earendil-works/pi-coding-agent"';
const runtime = '"../runtime/activity-observer.js"';
for (const declaration of [
  `import * as SDK from ${sdk};`,
  `import type * as SDK from ${sdk};`,
  `import SDK from ${sdk};`,
  `export * from ${sdk};`,
  `export * as SDK from ${sdk};`,
  `export { createAgentSession as make } from ${sdk};`,
  `import { SessionManager as Manager } from ${sdk};`,
  `import { type AgentSession } from ${sdk};`,
  `import { type ActivityObservationSource, ChildActivity } from ${runtime};`,
  `export * from ${runtime};`,
  `const load = () => import(${runtime});`,
  `const load = () => import(${sdk});`,
  `type Session = import(${sdk}).AgentSession;`,
])
  test(`UI boundary rejects hidden or live ownership: ${declaration}`, () => {
    assert.throws(
      () => assertUiDependencies(dependencies(declaration), "fixture"),
      assert.AssertionError,
    );
  });
for (const declaration of [
  `import { getMarkdownTheme, type Theme } from ${sdk};`,
  `export { type Theme } from ${sdk};`,
  `import type { ActivityObservationSource } from ${runtime};`,
  `import { type ActivityObservationSource } from ${runtime};`,
  `export type { ActivityObservationSource } from ${runtime};`,
  `export { type ActivityObservationSource } from ${runtime};`,
  `type Observation = import(${runtime}).ActivityObservationSource;`,
  `type UiTheme = import(${sdk}).Theme;`,
])
  test(`UI boundary permits explicit presentation/type dependencies: ${declaration}`, () => {
    assertUiDependencies(dependencies(declaration), "fixture");
  });

test("dependency inventory does not resolve computed imports", () => {
  assert.deepEqual(dependencies("const load = (path: string) => import(path);"), []);
});

test("lazy and inline type imports obey the runtime-to-UI boundary", () => {
  for (const syntax of [
    (path) => `const load = () => import(\`${path}\`);`,
    (path) => `type Observations = typeof import("${path}");`,
  ]) {
    for (const path of [
      "../../ui/agent-detail-layout.ts",
      "../../../joinery/controls.ts",
      "@pi-alehouse/joinery",
      "@pi-alehouse/joinery/controls",
    ])
      assert.throws(
        () => assertRuntimeDependencies(dependencies(syntax(path)), "nested/a.ts"),
        /runtime must not import UI modules/,
      );
    assertRuntimeDependencies(dependencies(syntax("../activity-observer.ts")), "nested/a.ts");
  }
});

const assertLibraryDependencies = (edges, area, name, checkedPaths) => {
  for (const { specifier, broad, directNamedImport, names } of edges) {
    // Filesystem access belongs only to the settings file reader and writer.
    if (area === sharedArea && !broad) {
      if (
        name === "ui-prompt-observer.mjs" &&
        specifier === "node:util" &&
        directNamedImport &&
        names.length === 1 &&
        names[0] === "types"
      )
        continue; // types.isProxy: never invoke a producer's proxy traps while observing UI.
      if (
        ["settings-files.mjs", "settings-write.mjs"].includes(name) &&
        ["node:fs", "node:path"].includes(specifier)
      )
        continue;
    }
    assert(
      checkedPaths.has(localTarget(area, name, specifier)),
      `${area}/${name}: library helpers must compose only with checked local sources, not ${specifier}`,
    );
  }
};

test("the shared boundary allows local composition, not SDK or orchestration edges", () => {
  const checkedPaths = new Set([`${sharedArea}/helper.mjs`]);
  const check = (text, name = "nested/a.mjs") =>
    assertLibraryDependencies(dependencies(text, name), sharedArea, name, checkedPaths);
  check('import * as helper from "../helper.mjs"; export { helper };');
  check('const load = () => import("../helper.mjs");');
  check('/** @typedef {import("../helper.mjs").Example} Example */\nexport {};');
  check('import { openSync } from "node:fs";', "settings-files.mjs");
  check('import { types } from "node:util";', "ui-prompt-observer.mjs");
  assert.throws(
    () => check('import { inspect } from "node:util";', "ui-prompt-observer.mjs"),
    assert.AssertionError,
  );
  assert.throws(() => check('import "node:crypto";', "settings-files.mjs"), assert.AssertionError);
  assert.throws(
    () => check('import { randomUUID } from "node:crypto";', "settings-write.mjs"),
    assert.AssertionError,
  );
  assert.throws(
    () => check('import "node:child_process";', "settings-write.mjs"),
    assert.AssertionError,
  );
  for (const text of [
    'import "../../../packages/steward/runtime/activity-observer.ts";',
    'import "../../../packages/hearth/core/owner-controller.ts";',
    'const load = () => import("@earendil-works/pi-tui");',
    '/** @typedef {import("@earendil-works/pi-tui").Component} Component */\nexport {};',
    'import { statSync } from "node:fs";',
    'import { types } from "node:util";',
    'import "../unchecked.mjs";',
  ])
    assert.throws(() => check(text), assert.AssertionError);
  assert.throws(
    () => check('import "node:child_process";', "settings-files.mjs"),
    assert.AssertionError,
  );
});

for (const area of [sharedArea, joineryInternal])
  test(`${area} runtime JS helpers and declarations remain SDK-free`, () => {
    const directory = sourceDirectory(area);
    const names = [...files(directory, ".mjs"), ...files(directory, ".d.mts")];
    assert(names.length > 0, area);
    const checkedPaths = new Set(names.map((name) => `${area}/${name}`));
    for (const name of names)
      assertLibraryDependencies(imports(new URL(name, directory)), area, name, checkedPaths);
  });

test("Joinery's TypeScript uses only Joinery and its Pi TUI peer", () => {
  const source = sourceDirectory(joinery);
  const names = files(source, ".ts");
  assert(names.includes("internal/centered-panel.ts"));
  for (const name of names)
    for (const { specifier } of imports(new URL(name, source)))
      assert(
        specifier === "@earendil-works/pi-tui" ||
          inArea(localTarget(joinery, name, specifier), joinery),
        `${joinery}/${name}: unexpected dependency ${specifier}`,
      );
});

const sourceExtension = /\.[cm]?[jt]sx?$/;
const sourceFiles = (area) =>
  files(sourceDirectory(area), "").filter((name) => sourceExtension.test(name));
const privatePanelFiles = new Set(sourceFiles(joineryInternal).map((name) => posix.basename(name)));
const joineryPackage = "@pi-alehouse/joinery";
const publicJoinery = new Set([
  `${joinery}/index.ts`,
  `${joinery}/controls.ts`,
  `${joinery}/format.ts`,
  joineryPackage,
  `${joineryPackage}/controls`,
  `${joineryPackage}/format`,
]);
const assertJoineryConsumer = (edges, area, name) => {
  const file = `${area}/${name}`;
  assert(!privatePanelFiles.has(posix.basename(name)), `${file}: panel file belongs to Joinery`);
  for (const { specifier } of edges) {
    const target = localTarget(area, name, specifier) ?? specifier;
    if (inArea(target, joinery) || inArea(target, joineryPackage))
      assert(publicJoinery.has(target), `${file}: use a public Joinery entry, not ${specifier}`);
  }
};

function assertJoineryConsumers(readImports = imports) {
  for (const area of ["src", steward, "packages/lantern"]) {
    const source = sourceDirectory(area);
    for (const name of sourceFiles(area))
      assertJoineryConsumer(readImports(new URL(name, source)), area, name);
  }
}

test("panel consumers use public Joinery entries, not local copies", () => {
  assertJoineryConsumers();
});

test("the Joinery consumer scan rejects a private import from a non-Joinery source", () => {
  const entry = new URL("commands/entry.ts", sourceDirectory("src"));
  assert.throws(
    () =>
      assertJoineryConsumers((file) =>
        file.href === entry.href
          ? dependencies('import "../../packages/joinery/internal/dock.mjs";')
          : imports(file),
      ),
    /src\/commands\/entry\.ts: use a public Joinery entry/,
  );
});

test("Joinery boundary rejects private imports and copies of Joinery files", () => {
  const check = (text, area = steward) =>
    assertJoineryConsumer(dependencies(text), area, "lib/view.ts");
  check('import "../../joinery/controls.ts";');
  check('import "@pi-alehouse/joinery/controls";');
  for (const text of [
    'type Stack = typeof import("../../joinery/internal/dock.mjs");',
    'const load = () => import("@pi-alehouse/joinery/internal/dock.mjs");',
  ])
    assert.throws(() => check(text), /use a public Joinery entry/);
  assert.throws(
    () => assertJoineryConsumer([], "packages/lantern", "lib/dock.mjs"),
    /panel file belongs to Joinery/,
  );
});

const settingsArea = "src/settings";
const settingsPath = (name) => `${settingsArea}/${name}.ts`;
const sharedSettingsModules = [
  "document.ts",
  "fields.ts",
  "layers.ts",
  "report.ts",
  "save.ts",
  "source-edit.ts",
  "ui.ts",
];
/** The packages each settings module may use beyond shared settings. */
const settingsExternals = {
  "document.ts": ["yaml"],
  "save.ts": ["node:util"],
  "source-edit.ts": ["node:util", "yaml"],
};
const settingsFiles = `${sharedArea}/settings-files.mjs`;

test("YAML projections and edits depend on data validators, not the filesystem, a model registry or a test codec", () => {
  const area = settingsArea;
  const source = sourceDirectory(area);
  assert.deepEqual(files(source, ".ts").sort(), sharedSettingsModules);
  for (const name of sharedSettingsModules) {
    for (const { specifier } of imports(new URL(name, source))) {
      const target = localTarget(area, name, specifier);
      if (inArea(target, area)) {
        assert(
          sharedSettingsModules.some((module) => target === `${area}/${module}`),
          `${name}: settings modules must stay within shared settings`,
        );
        continue;
      }
      assert(
        settingsExternals[name]?.includes(specifier),
        `${area}/${name}: unexpected settings dependency ${specifier}`,
      );
    }
  }
  for (const [pkgArea, name, allowedExtra] of [
    [`${steward}/settings`, "delegation.ts", []],
    [`packages/lantern/settings`, "footer.ts", []],
    [
      `packages/lantern/settings`,
      "footer-recipe.ts",
      ["node:util", `${sharedArea}/overlay-protocol.mjs`],
    ],
  ]) {
    for (const { specifier } of imports(new URL(name, sourceDirectory(pkgArea)))) {
      const target = localTarget(pkgArea, name, specifier);
      assert(
        inArea(target, settingsArea) ||
          inArea(target, pkgArea) ||
          allowedExtra.includes(target ?? specifier),
        `${pkgArea}/${name}: unexpected settings dependency ${specifier}`,
      );
    }
  }
});

test("only Steward's delegation settings reader and report read the role projection", () => {
  const roleParser = `${steward}/settings/roles.ts`;
  const readers = [`${runtimeArea}/delegation-settings.ts`, `${runtimeArea}/settings-report.ts`];
  const consumers = [];
  for (const area of ["src", "packages"]) {
    const source = sourceDirectory(area);
    for (const name of sourceFiles(area)) {
      const file = `${area}/${name}`;
      for (const edge of imports(new URL(name, source))) {
        const specifier = edge.specifier.replace(/[?#].*$/u, "");
        const target = localTarget(area, name, specifier)?.replace(/\.[cm]?js$/u, ".ts");
        if (target !== roleParser && target !== `${steward}/settings/roles`) continue;
        assert(readers.includes(file), `Unexpected role projection reader: ${file}`);
        assert(
          edge.directNamedImport && !edge.typeOnly && edge.names.includes("resolveRoleSettings"),
        );
        consumers.push(file);
      }
    }
  }
  assert.deepEqual(consumers.sort(), readers);
});

test("the role projection depends only on settings shape, layer helpers and Hearth tool names", () => {
  const area = `${steward}/settings`;
  const name = "roles.ts";
  for (const edge of imports(new URL(name, sourceDirectory(area)), strictImports)) {
    const target = localTarget(area, name, edge.specifier);
    assert(
      (target === settingsPath("fields") && edge.directNamedImport) ||
        (target === settingsPath("layers") && edge.typeOnly) ||
        (target === `${steward}/settings/delegation.ts` &&
          edge.directNamedImport &&
          !edge.typeOnly &&
          edge.names.toSorted().join() === "delegationFields,isDelegationRoleName") ||
        (target === `${hearth}/index.ts` &&
          edge.directNamedImport &&
          !edge.typeOnly &&
          edge.names.toSorted().join() === "communicationToolNames,parentToolNames"),
      `${name}: unexpected role projection dependency ${edge.specifier}`,
    );
  }
});

const stewardSources = Object.fromEntries(
  Object.entries(stewardModules).map(([entry, members]) => [
    entry,
    new Set(members.map((member) => member.slice("lib/".length).replace(/\.(d\.ts|js)$/, ".ts"))),
  ]),
);

const stewardIndex = `${steward}/index.ts`;
const stewardHost = `${steward}/host.ts`;
const stewardRouter = `${steward}/router.ts`;
const stewardRoute = `${runtimeArea}/resolve-route.ts`;
const stewardLocalTarget = (file, specifier) =>
  localTarget(posix.dirname(file), posix.basename(file), specifier)?.replace(/\.js$/, ".ts");

function assertStewardSource(entry, file, edges) {
  const allowed = stewardSources[entry];
  const importer = `lib/${file}`;
  for (const edge of edges) {
    const { specifier, broad } = edge;
    const target = stewardLocalTarget(file, specifier);
    // The stage compiler rewrites named imports and re-exports of sibling
    // Hearth and Joinery sources to known public npm entries; neither is staged.
    const siblingEntry = stewardSiblingSourceEntries[target];
    assert(
      target
        ? (allowed.has(target) && allowsStewardLocalEdge(importer, `lib/${target}`, edge)) ||
            (!broad && siblingEntry && allowsStewardExternal(importer, siblingEntry))
        : !inArea(specifier, "@pi-alehouse") && allowsStewardExternal(importer, specifier),
      `${entry}: ${file} has unexpected Steward dependency ${specifier}`,
    );
  }
}

test("Steward source and type-only imports reach exactly the artifact closures", () => {
  for (const [entry, paths] of Object.entries(stewardSources)) {
    const reached = new Set();
    function walk(file) {
      if (reached.has(file)) return;
      reached.add(file);
      const source = new URL(posix.basename(file), sourceDirectory(posix.dirname(file)));
      const edges = imports(source, strictImports);
      assertStewardSource(entry, file, edges);
      for (const { specifier } of edges) {
        const target = stewardLocalTarget(file, specifier);
        if (!paths.has(target)) continue;
        walk(target);
        // The packager always stages helpers together with their declarations.
        if (target.endsWith(".mjs")) walk(target.replace(/\.mjs$/, ".d.mts"));
        if (target.endsWith(".d.mts")) walk(target.replace(/\.d\.mts$/, ".mjs"));
      }
    }
    walk(entry === "." ? stewardIndex : stewardHost);
    assert.deepEqual(reached, paths, `${entry}: expected exact source closure`);
  }
});

test("Steward entries open Hearth sessions only through Hearth's public runtime", () => {
  const hearthEdges = (file) =>
    imports(new URL(posix.basename(file), sourceDirectory(steward)), strictImports).filter(
      ({ specifier, typeOnly }) =>
        !typeOnly && stewardLocalTarget(file, specifier)?.startsWith(`${hearth}/`),
    );
  const [index] = hearthEdges(stewardIndex);
  assert.equal(index.specifier, "../hearth/index.ts");
  assert.deepEqual(index.names.sort(), ["bindAgentTools", "openPluginSession"]);
  const host = hearthEdges(stewardHost).find(({ names }) => names.includes("openHearthSession"));
  assert.equal(host?.specifier, "../hearth/index.ts");
  assert.deepEqual(host.names.filter((name) => !host.typeNames.includes(name)).sort(), [
    "openHearthSession",
    "reserveParentForHost",
  ]);
});

test("Steward rejects cross-entry, private Hearth and unreviewed edges", () => {
  for (const [file, text] of [
    [stewardIndex, 'import "./host.ts";'],
    [stewardIndex, 'const host = await import("./host.ts");'],
    [stewardIndex, 'import { createOwnerTools } from "../hearth/tools/parent-tools.ts";'],
    [stewardIndex, 'import { openSession } from "../hearth/runtime/session.ts";'],
    [stewardIndex, 'import * as hearth from "../hearth/index.ts";'],
    [stewardIndex, 'export * from "../hearth/index.ts";'],
    [stewardIndex, 'import "./ui/agent-detail-layout.ts";'],
    [stewardHost, 'import "./index.ts";'],
    [stewardHost, 'import { claimParent } from "../hearth/runtime/parent-claims.ts";'],
    [stewardRouter, 'import "./host.ts";'],
    [stewardRouter, 'import "./runtime/delegation-settings.ts";'],
    [stewardRouter, `import { createAgentSession } from ${sdk};`],
    [stewardRoute, 'import { OwnerController } from "../../hearth/core/owner-controller.ts";'],
    [stewardRoute, 'import "../router.ts";'],
  ])
    assert.throws(
      () => assertStewardSource(".", file, dependencies(text, file, strictImports)),
      /unexpected Steward dependency/,
    );
});

test("Steward rejects unshipped implementation types and undeclared packages", () => {
  for (const [entry, file, specifier] of [
    ["./host", stewardHost, "./index.ts"],
    ["./host", stewardHost, "./runtime/activity-observer.ts"],
    ["./host", stewardHost, "./presentation/observe-display.ts"],
    ["./host", stewardHost, "./ui/panel-coordinator.ts"],
    ["./host", stewardHost, "./ui/agent-detail-layout.ts"],
    ["./host", stewardHost, "../../src/settings/layers.ts"],
    ["./host", stewardHost, "node:module"],
    ["./host", stewardHost, "pi-web-access"],
    ["./host", stewardHost, "@earendil-works/pi-tui"],
    ["./host", stewardHost, "@pi-alehouse/hearth"],
    [".", stewardIndex, "node:crypto"],
    [".", stewardIndex, "typebox"],
    [".", stewardRouter, "pi-web-access"],
    [".", stewardRouter, "../hearth/runtime/session.ts"],
    [".", stewardRoute, "@earendil-works/pi-coding-agent/dist/core/model-registry.js"],
    [".", `${runtimeArea}/delegation-settings.ts`, "yaml"],
  ])
    assert.throws(
      () =>
        assertStewardSource(
          entry,
          file,
          dependencies(
            `type Unshipped = typeof import(${JSON.stringify(specifier)});`,
            file,
            strictImports,
          ),
        ),
      /unexpected Steward dependency/,
    );
  assert.throws(
    () =>
      assertStewardSource(
        "./host",
        stewardHost,
        dependencies(
          'import type { PrivateScheduler } from "../hearth/core/observation-scheduler.ts";',
        ),
      ),
    /unexpected Steward dependency/,
  );
});

const commandEntry = "src/commands/entry.ts";
const sdkPackage = "@earendil-works/pi-coding-agent";
const commandConsumers = new Set([
  "packages/lantern/index.ts",
  "packages/lantern/stats.ts",
  "packages/lantern/monitoring.ts",
  `${steward}/index.ts`,
]);
const isCommandEntryImport = (area, name, edge) =>
  commandConsumers.has(`${area}/${name}`) &&
  localTarget(area, name, edge.specifier) === commandEntry &&
  edge.directNamedImport &&
  !edge.typeOnly &&
  edge.names.length === 1 &&
  edge.names[0] === "alehouseCommands";

function assertCommandEntryDependencies(edges) {
  for (const { specifier, typeOnly } of edges)
    assert(
      specifier === sdkPackage && typeOnly,
      `${commandEntry}: only Pi SDK types are allowed, not ${specifier}`,
    );
}

test("the shared command entry has no runtime imports and its consumers use the exact leaf", () => {
  assertCommandEntryDependencies(
    imports(new URL("entry.ts", sourceDirectory("src/commands")), strictImports),
  );
  for (const path of commandConsumers) {
    const area = posix.dirname(path);
    const name = posix.basename(path);
    const edges = imports(new URL(name, sourceDirectory(area)), strictImports);
    const commandEdges = edges.filter(({ specifier }) =>
      inArea(localTarget(area, name, specifier), "src/commands"),
    );
    assert.equal(commandEdges.length, 1, `${path}: expected one shared command entry import`);
    assert(isCommandEntryImport(area, name, commandEdges[0]), path);
  }
});

test("the shared command entry refuses runtime SDK, sibling and opaque import paths", () => {
  for (const text of [
    `import { type ExtensionAPI } from "${sdkPackage}";`,
    `import type { ExtensionAPI } from "${sdkPackage}";`,
  ])
    assertCommandEntryDependencies(dependencies(text, commandEntry, strictImports));
  for (const text of [
    `import { getAgentDir } from "${sdkPackage}";`,
    `import "${sdkPackage}";`,
    `const load = () => import("${sdkPackage}");`,
    'import type { Something } from "./something.ts";',
    'import { readFile } from "node:fs";',
    "const load = (path: string) => import(path);",
    `const sdk = require("${sdkPackage}");`,
    '/// <reference path="./extra.ts" />',
  ])
    assert.throws(
      () => assertCommandEntryDependencies(dependencies(text, commandEntry, strictImports)),
      /only Pi SDK types|cannot audit a computed import|unexpected CommonJS|unexpected triple-slash/,
    );
});

const lanternArea = "packages/lantern";
const lanternExternal = new Set([
  "@earendil-works/pi-ai",
  sdkPackage,
  "@earendil-works/pi-tui",
  "node:util",
]);
const lanternLeaves = new Set([
  `${joinery}/controls.ts`,
  `${joinery}/format.ts`,
  ...[
    "overlay-protocol",
    "stats-protocol",
    "ui-prompt-observer",
    "usage-attribution",
    "usage-figures",
  ].map((name) => `${sharedArea}/${name}.mjs`),
]);

const lanternPainters = ["context-rows.ts", "cost-view.ts", "footer-layout.ts"];

function assertLanternDependencies(edges, name) {
  const painter = lanternPainters.includes(name);
  for (const edge of edges) {
    const { specifier } = edge;
    const target = localTarget(lanternArea, name, specifier);
    const pathIo = ["footer.ts", "settings-report.ts"].includes(name) && specifier === "node:path";
    if (
      painter &&
      (target === `${lanternArea}/settings.ts` || target === `${lanternArea}/settings-report.ts`)
    )
      assert(edge.typeOnly, `${name}: painting must not load ${specifier}`);
    if (painter && target === settingsPath("ui")) {
      if (edge.typeOnly) continue;
      const message = `${name}: painting may import only the usage defaults from ${specifier}`;
      assert(edge.directNamedImport && !edge.broad, message);
      const values = edge.names.filter((key) => !edge.typeNames.includes(key));
      assert.deepEqual(values, ["DEFAULT_USAGE_THRESHOLDS"], message);
      continue;
    }
    const settingsReader =
      (name === "settings.ts" &&
        [settingsFiles, ...["layers", "ui"].map(settingsPath)].includes(target)) ||
      (name === "settings-report.ts" &&
        [settingsFiles, ...["layers", "report", "ui"].map(settingsPath)].includes(target)) ||
      (name === "settings/footer.ts" &&
        ["fields", "layers", "ui"].map(settingsPath).includes(target));
    assert(
      inArea(target, lanternArea) ||
        lanternLeaves.has(target) ||
        lanternExternal.has(specifier) ||
        pathIo ||
        settingsReader ||
        isCommandEntryImport(lanternArea, name, edge),
      `${lanternArea}/${name}: unexpected monitoring dependency ${specifier}`,
    );
  }
}

test("Lantern source composes only with its own modules, public Joinery entries and neutral leaves", () => {
  const source = sourceDirectory(lanternArea);
  for (const name of sourceFiles(lanternArea))
    assertLanternDependencies(imports(new URL(name, source), strictImports), name);
});

test("Cost, Context and the footer paint without loading either settings reader", () => {
  for (const name of lanternPainters) {
    for (const text of [
      'import { readLanternSettings } from "./settings.ts";',
      'import { readLanternSettingsReport } from "./settings-report.ts";',
    ])
      assert.throws(() => assertLanternDependencies(dependencies(text), name), /must not load/);
  }
});

test("painters can import UI types but only the usage defaults at runtime", () => {
  for (const name of lanternPainters) {
    const check = (text) =>
      assertLanternDependencies(dependencies(text, name, strictImports), name);
    check('import type { UsageThresholds as Limits } from "../../src/settings/ui.ts";');
    check('type Limits = import("../../src/settings/ui.ts").UsageThresholds;');
    check('import { DEFAULT_USAGE_THRESHOLDS, type UsageColor } from "../../src/settings/ui.ts";');
    for (const text of [
      'import { resolveUsageThresholds } from "../../src/settings/ui.ts";',
      'import { DEFAULT_USAGE_THRESHOLDS, resolveUsageThresholds } from "../../src/settings/ui.ts";',
      'import {} from "../../src/settings/ui.ts";',
    ])
      assert.throws(() => check(text), /only the usage defaults/);
  }
});

test("Lantern cannot import Steward or open files itself", () => {
  for (const specifier of ["../steward/index.ts", "@pi-alehouse/steward", "node:fs", "node:crypto"])
    for (const name of ["index.ts", "settings.ts", "settings-report.ts"])
      assert.throws(
        () => assertLanternDependencies(dependencies(`import ${JSON.stringify(specifier)};`), name),
        /unexpected monitoring dependency/,
      );
});

test("Lantern's plugin entry delegates footer mounting to registerFooter", () => {
  const edges = imports(new URL("index.ts", sourceDirectory(lanternArea)));
  assert(
    edges.some(
      ({ specifier, names, directNamedImport, typeOnly }) =>
        localTarget(lanternArea, "index.ts", specifier) === `${lanternArea}/footer.ts` &&
        directNamedImport &&
        !typeOnly &&
        names.includes("registerFooter"),
    ),
    `${lanternArea}/index.ts must use Lantern's registerFooter`,
  );
});

test("Lantern's footer depends on neither Hearth nor Steward, even transitively", () => {
  const visited = new Set();
  const orchestration = [sourceDirectory(hearth), sourceDirectory(steward)];
  const visit = (file) => {
    if (visited.has(file.href)) return;
    assert(
      !file.pathname.includes("/orchestration/") &&
        !orchestration.some(({ pathname }) => file.pathname.startsWith(pathname)),
      `footer must not depend on ${file.pathname}`,
    );
    visited.add(file.href);
    for (const { specifier } of imports(file)) {
      assert(
        !specifier.includes("orchestration") &&
          !/^@pi-alehouse\/(hearth|steward)(\/|$)/.test(specifier),
        `footer must not depend on ${specifier}`,
      );
      if (relative(specifier)) visit(new URL(specifier, file));
    }
  };
  visit(new URL("../../../packages/lantern/footer.ts", import.meta.url));
  for (const name of ["usage-attribution.mjs", "overlay-protocol.mjs"])
    assert(visited.has(new URL(name, shared).href), `footer must use shared ${name}`);
});
