import { createRequire, isBuiltin } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
export const isRelative = (specifier) => specifier.startsWith("./") || specifier.startsWith("../");

// Include declaration and JSDoc imports. Only literal ESM references can be
// checked against the files in a package.
export function moduleReferences(path, text, visit, checkLookups = false) {
  // Product inventory checks can run before development dependencies are installed.
  const ts = require("typescript");
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const diagnostic = source.parseDiagnostics[0];
  if (diagnostic) {
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
    throw new Error(`Cannot parse ${path}: TS${diagnostic.code}: ${message}`);
  }

  function unwrap(node) {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    return node;
  }

  function isMetaResolve(expression) {
    const callee = unwrap(expression);
    if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee))
      return false;
    const receiver = unwrap(callee.expression);
    if (!ts.isMetaProperty(receiver) || receiver.keywordToken !== ts.SyntaxKind.ImportKeyword)
      return false;
    if (ts.isPropertyAccessExpression(callee)) return callee.name.text === "resolve";
    const key = unwrap(callee.argumentExpression);
    return ts.isStringLiteralLike(key) && key.text === "resolve";
  }

  function scan(node) {
    let reference;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isJSDocImportTag(node)) {
      reference = node.moduleSpecifier;
    } else if (ts.isImportTypeNode(node)) {
      reference = ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined;
      if (!reference) throw new Error(`${path}: cannot resolve import type`);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (checkLookups && isMetaResolve(node.expression)))
    ) {
      reference = node.arguments[0];
      if (!reference) throw new Error(`${path}: missing module specifier`);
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
      const typeOnly =
        source.isDeclarationFile || ts.isImportTypeNode(node) || ts.isJSDocImportTag(node);
      visit(reference, node, typeOnly);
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

export function moduleEdges(member, contents, modules, isolatedCore) {
  const inCore = isolatedCore && member.startsWith(isolatedCore);
  const edges = [];
  function record({ text: specifier }, _node, typeOnly) {
    const target = isRelative(specifier) ? join(dirname(member), specifier) : undefined;
    if (target) {
      const file = typeOnly ? target.replace(/\.(m?)js$/, ".d.$1ts") : target;
      if (!modules.has(file) || (inCore && !file.startsWith(isolatedCore)))
        throw new Error(`${member} imports ${specifier} outside its package closure`);
    } else if (inCore && !isBuiltin(specifier)) {
      throw new Error(`${member} imports undeclared ${specifier}`);
    }
    edges.push({ specifier, target, typeOnly });
  }
  // A lookup counts against core isolation, but cannot satisfy a plugin's required import.
  moduleReferences(member, contents.toString(), record, inCore);
  return edges;
}
