import {
  constants,
  copyFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  allowsStewardExternal,
  allowsStewardLocalEdge,
  assertStewardEntrypoints,
  stewardCommandOutputs,
  stewardData,
  stewardEntrypoints,
  stewardModules,
  stewardReportOutputs,
  stewardSaveOutputs,
  stewardSiblingSourceEntries,
  stewardYamlOutputs,
} from "./checks/steward-artifact.mjs";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const packages = join(root, "packages");
const stewardMembers = new Set(Object.values(stewardModules).flat());
const sharedCopy = (file) => [file, `lib/${file}`];
const specs = new Map([
  [
    "hearth",
    {
      notices: true,
      copies: ["mjs", "d.mts"].map((ext) => sharedCopy(`src/shared/usage-attribution.${ext}`)),
      isolatedCore: "lib/packages/hearth/core/",
    },
  ],
  [
    "joinery",
    {
      data: [
        [
          "packages/joinery/themes/alehouse-base16-terminal.json",
          "themes/alehouse-base16-terminal.json",
        ],
      ],
      copies: [
        "centered-dismiss",
        "centered-resize",
        "dock",
        "overlay-mount",
        "panel-chrome",
        "panel-close-control",
        "panel-close-hover",
        "panel-frame",
        "panel-text-selection",
        "selection-geometry",
        "shortcut-hint",
        "tui-renderer-identity",
      ].flatMap((name) =>
        ["mjs", "d.mts"].map((ext) => [
          `packages/joinery/internal/${name}.${ext}`,
          `lib/internal/${name}.${ext}`,
        ]),
      ),
    },
  ],
  [
    "lantern",
    {
      siblingEntries: {
        "packages/joinery/controls.ts": "@pi-alehouse/joinery/controls",
        "packages/joinery/format.ts": "@pi-alehouse/joinery/format",
      },
      requiredSiblingEntry: "@pi-alehouse/joinery/controls",
      extraOutputs: [
        "lib/src/commands/entry.js",
        ...["document", "fields", "layers", "report", "ui"].map(
          (name) => `lib/src/settings/${name}.js`,
        ),
      ],
      copies: [
        "overlay-protocol",
        "settings-files",
        "stats-protocol",
        "ui-prompt-observer",
        "usage-attribution",
        "usage-figures",
      ].map((name) => sharedCopy(`src/shared/${name}.mjs`)),
    },
  ],
  [
    "steward",
    {
      entries: Object.values(stewardEntrypoints).map(({ import: entry }) =>
        entry.slice("./lib/".length).replace(/\.js$/, ".ts"),
      ),
      siblingEntries: stewardSiblingSourceEntries,
      extraOutputs: [
        ...stewardCommandOutputs,
        ...stewardReportOutputs,
        ...stewardSaveOutputs,
        ...stewardYamlOutputs,
      ],
      copies: [...stewardMembers]
        .filter((member) => member.startsWith("lib/src/shared/"))
        .map((member) => sharedCopy(member.slice("lib/".length))),
      data: stewardData,
      notices: true,
      validateManifest: assertStewardEntrypoints,
      audit: auditSteward,
    },
  ],
]);

const isIn = (path, dir) => path.startsWith(dir + sep);
const isRelative = (specifier) => specifier.startsWith("./") || specifier.startsWith("../");
const isDeclaration = (path) => /\.d\.(ts|mts)$/.test(path);
const packageNameOf = (specifier) => specifier.match(/^(@[^/]+\/[^/]+|[^/]+)/)?.[0];
const isSiblingPackage = (name) => name?.startsWith("@pi-alehouse/");

function failDiagnostics(diagnostics) {
  if (diagnostics.length) {
    throw new Error(
      ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCanonicalFileName: (path) => path,
        getCurrentDirectory: () => root,
        getNewLine: () => "\n",
      }),
    );
  }
}

// Include declaration and JSDoc imports in the closure. Only literal ESM
// references can be checked against the staged files.
function moduleReferences(path, text, visit) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  function scan(node) {
    let reference;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      reference = node.moduleSpecifier;
    } else if (ts.isImportTypeNode(node)) {
      reference = ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined;
      if (!reference) throw new Error(`${path}: cannot resolve import type`);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      reference = node.arguments[0];
      if (!reference) throw new Error(`${path}: missing dynamic import specifier`);
    } else if (
      ts.isExternalModuleReference(node) ||
      (ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require")
    ) {
      throw new Error(`${path}: unexpected CommonJS module reference`);
    }
    if (reference) {
      if (!ts.isStringLiteralLike(reference))
        throw new Error(`${path}: cannot resolve non-literal module reference`);
      visit(reference, node);
    }
    ts.forEachChild(node, scan);
    for (const doc of node.jsDoc ?? []) scan(doc);
  }
  scan(source);
  if (
    source.referencedFiles.length ||
    source.typeReferenceDirectives.length ||
    source.libReferenceDirectives.length
  ) {
    throw new Error(`${path}: unexpected triple-slash reference`);
  }
  return source;
}

function rewriteSpecifiers(path, text, replacement) {
  const edits = [];
  const source = moduleReferences(path, text, (reference, node) => {
    const rewritten = replacement(reference.text, node);
    if (rewritten !== undefined) edits.push({ reference, rewritten });
  });
  for (const { reference, rewritten } of edits.reverse()) {
    text =
      text.slice(0, reference.getStart(source)) +
      JSON.stringify(rewritten) +
      text.slice(reference.end);
  }
  return text;
}

function usePublicSiblingEntries(path, text, source, siblingEntries) {
  return rewriteSpecifiers(path, text, (specifier, node) => {
    if (isSiblingPackage(packageNameOf(specifier))) {
      throw new Error(`${path}: use a relative sibling source import for ${specifier}`);
    }
    if (!isRelative(specifier)) return;
    const target = resolve(dirname(path), specifier);
    if (!isIn(target, packages) || isIn(target, source)) return;
    const entry = siblingEntries.get(target);
    if (!entry) throw new Error(`${path}: unsupported sibling package import ${specifier}`);
    const named =
      (ts.isImportDeclaration(node) &&
        !node.importClause?.name &&
        node.importClause?.namedBindings?.kind === ts.SyntaxKind.NamedImports) ||
      (ts.isExportDeclaration(node) && node.exportClause?.kind === ts.SyntaxKind.NamedExports);
    if (!named) {
      throw new Error(`${path}: use named bindings across the ${entry} package boundary`);
    }
    return entry;
  });
}

function compile(source, output, spec, siblingEntries) {
  const lib = join(output, "lib");
  const config = ts.getParsedCommandLineOfConfigFile(
    join(source, "tsconfig.json"),
    { noEmit: false, outDir: lib },
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => failDiagnostics([diagnostic]),
    },
  );
  failDiagnostics(config.errors);
  const host = ts.createCompilerHost(config.options);
  const isProductSource = (path) => isIn(path, source) && path.endsWith(".ts");
  if (siblingEntries.size) {
    const read = host.readFile.bind(host);
    // Typecheck the public sibling bindings using the package tsconfig paths.
    host.readFile = (path) => {
      const text = read(path);
      return text !== undefined && isProductSource(path)
        ? usePublicSiblingEntries(path, text, source, siblingEntries)
        : text;
    };
  }
  const entries = spec.entries?.map((path) => join(root, path)) ?? config.fileNames;
  const program = ts.createProgram(entries, config.options, host);
  failDiagnostics(ts.getPreEmitDiagnostics(program));
  const extraOutputs = new Map(
    (spec.extraOutputs ?? []).map((member) => [
      member,
      join(root, member.slice("lib/".length).replace(/\.(d\.ts|js)$/, ".ts")),
    ]),
  );
  const emitted = new Map();
  const result = program.emit(undefined, (path, text, _bom, _onError, sources) => {
    if (sources?.length !== 1) return;
    const original = sources[0].fileName;
    const member = relative(output, path);
    if (!isProductSource(original) && extraOutputs.get(member) !== original) return;
    if (!isIn(path, lib)) throw new Error(`Unexpected compiler output: ${path}`);
    if (path.endsWith(".d.ts")) {
      // TS can retain source .ts extensions in declaration-only imports.
      text = rewriteSpecifiers(path, text, (specifier) => {
        if (isRelative(specifier) && specifier.endsWith(".ts") && !isDeclaration(specifier))
          return specifier.slice(0, -3) + ".js";
      });
    }
    emitted.set(member, text);
  });
  failDiagnostics(result.diagnostics);
  if (result.emitSkipped) throw new Error("Compiler skipped emit");
  for (const member of extraOutputs.keys())
    if (!emitted.has(member)) throw new Error(`Missing shared compiler output: ${member}`);
  return emitted;
}

function auditImports(modules, manifest, spec, siblingEntries) {
  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ]);
  const publicEntries = new Set(siblingEntries.values());
  const runtimeImports = new Set();
  for (const [member, contents] of modules) {
    const core = spec.isolatedCore;
    const inCore = core && member.startsWith(core);
    moduleReferences(member, contents.toString(), ({ text: specifier }, node) => {
      const typeOnly = isDeclaration(member) || ts.isImportTypeNode(node);
      if (isRelative(specifier)) {
        const target = join(dirname(member), specifier);
        const file = typeOnly ? target.replace(/\.(m?)js$/, ".d.$1ts") : target;
        if (!modules.has(file) || (inCore && !file.startsWith(core)))
          throw new Error(`${member} imports ${specifier} outside its package closure`);
      } else if (!isBuiltin(specifier)) {
        const name = packageNameOf(specifier);
        if (
          inCore ||
          !declared.has(name) ||
          (isSiblingPackage(name) && !publicEntries.has(specifier))
        )
          throw new Error(`${member} imports undeclared ${specifier}`);
        if (!typeOnly) runtimeImports.add(specifier);
      }
    });
  }
  if (spec.requiredSiblingEntry && !runtimeImports.has(spec.requiredSiblingEntry))
    throw new Error(`Missing runtime import of ${spec.requiredSiblingEntry}`);
}

function auditSteward(modules) {
  for (const [entry, { import: js, types }] of Object.entries(stewardEntrypoints)) {
    const expected = new Set(stewardModules[entry]);
    const visited = new Set();
    function visit(member) {
      if (visited.has(member)) return;
      if (!expected.has(member) || !modules.has(member))
        throw new Error(`Unexpected or missing Steward ${entry} module: ${member}`);
      visited.add(member);
      // The same per-module edge rules also keep the shared settings readers
      // independent of the plugin-only writer.
      moduleReferences(member, modules.get(member).toString(), ({ text: specifier }, node) => {
        const target = isRelative(specifier) ? join(dirname(member), specifier) : undefined;
        if (target) {
          const typeOnly = isDeclaration(member) || ts.isImportTypeNode(node);
          if (!allowsStewardLocalEdge(member, target, { typeOnly }))
            throw new Error(`${member}: unexpected Steward local module ${specifier}`);
          visitPair(target);
        } else if (!allowsStewardExternal(member, specifier)) {
          throw new Error(`${member}: unexpected Steward external module ${specifier}`);
        }
      });
    }

    function visitPair(path) {
      const match = path.match(/^(.*)\.(?:d\.)?(m?)(?:js|ts)$/);
      if (!match) throw new Error(`Unsupported staged module extension: ${path}`);
      const [, stem, moduleKind] = match;
      visit(`${stem}.${moduleKind}js`);
      visit(`${stem}.d.${moduleKind}ts`);
    }

    visit(js.slice(2));
    visit(types.slice(2));
    for (const member of expected)
      if (!visited.has(member)) throw new Error(`Missing Steward ${entry} module: ${member}`);
  }
  for (const member of modules.keys())
    if (!stewardMembers.has(member)) throw new Error(`Unexpected Steward module: ${member}`);
}

function stage(product, output, spec) {
  const source = join(packages, product);
  const manifestBytes = readFileSync(join(source, "package.json"));
  const manifest = JSON.parse(manifestBytes.toString());
  spec.validateManifest?.(manifest);
  const siblingEntries = new Map(
    Object.entries(spec.siblingEntries ?? {}).map(([path, entry]) => [join(root, path), entry]),
  );

  // Claim a new directory without merging with an existing destination.
  // Write the manifest only when the whole staged package is ready.
  mkdirSync(output);
  const modules = compile(source, output, spec, siblingEntries);
  for (const [file, member] of spec.copies ?? []) {
    const original = join(root, file);
    if (realpathSync(original) !== original)
      throw new Error(`Unexpected helper alias: ${original}`);
    if (modules.has(member)) throw new Error(`Duplicate staged module: ${member}`);
    modules.set(member, readFileSync(original));
  }
  const entries = [
    ...Object.values(manifest.exports ?? {}).flatMap(({ import: js, types }) => [js, types]),
    ...(manifest.pi?.extensions ?? []),
  ];
  for (const entry of entries)
    if (!modules.has(entry.slice(2))) throw new Error(`Missing package entry: ${entry}`);
  auditImports(modules, manifest, spec, siblingEntries);
  spec.audit?.(modules);

  for (const [member, contents] of modules) {
    const path = join(output, member);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents, { flag: "wx" });
  }
  // Data is not a module: no import reaches it, so it is copied, not audited.
  for (const [file, member] of spec.data ?? []) {
    const original = join(root, file);
    if (realpathSync(original) !== original) throw new Error(`Unexpected data alias: ${original}`);
    if (modules.has(member)) throw new Error(`Duplicate staged member: ${member}`);
    const path = join(output, member);
    mkdirSync(dirname(path), { recursive: true });
    copyFileSync(original, path, constants.COPYFILE_EXCL);
  }
  copyFileSync(join(root, "LICENSE"), join(output, "LICENSE"), constants.COPYFILE_EXCL);
  copyFileSync(join(source, "README.md"), join(output, "README.md"), constants.COPYFILE_EXCL);
  if (spec.notices)
    copyFileSync(
      join(root, "THIRD_PARTY_NOTICES.md"),
      join(output, "THIRD_PARTY_NOTICES.md"),
      constants.COPYFILE_EXCL,
    );
  writeFileSync(join(output, "package.json"), manifestBytes, { flag: "wx" });
  console.log(`Staged local ${manifest.name} preview in ${output}`);
}

const args = process.argv.slice(2);
const [product, destination] = args;
const spec = specs.get(product);
try {
  if (args.length !== 2 || !spec || !destination || destination.startsWith("-"))
    throw new Error(
      "Usage: node scripts/stage-package.mjs <hearth|joinery|lantern|steward> <new-output-directory>",
    );
  stage(product, resolve(destination), spec);
} catch (error) {
  console.error(`stage-package: ${error.message}`);
  process.exitCode = 1;
}
