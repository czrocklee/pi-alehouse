import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { packageRoot } from "./generate-workers.mjs";
import { normalizeVendorImports, removeGlobalNpmProbe } from "./normalize-runtime-imports.mjs";

export function prepareAuthority(
  output = join(packageRoot, "generated/authority"),
  root = packageRoot,
) {
  // A direct dependency, never the ambient/global Pi installation. Keep its
  // package boundary (#src imports), source and parser WASM assets intact.
  const upstream = resolve(
    dirname(createRequire(join(root, "package.json")).resolve("@gotgenes/pi-permission-system")),
    "..",
  );
  const pkg = JSON.parse(readFileSync(join(upstream, "package.json"), "utf8"));
  assert.equal(pkg.version, "32.0.3", "Permission authority must be pinned to 32.0.3");
  mkdirSync(output, { recursive: true });
  const vendor = join(output, "vendor");
  rmSync(vendor, { recursive: true, force: true });
  cpSync(upstream, vendor, {
    recursive: true,
    dereference: true,
    filter: (path) => {
      const parts = relative(upstream, path).split(/[\\/]/);
      // Non-executable upstream documentation need not be shipped/hashed on
      // every launch. Retain LICENSE, package imports, schemas and WASM assets.
      return (
        !parts.includes("node_modules") && !["docs", "README.md", "CHANGELOG.md"].includes(parts[0])
      );
    },
  });
  execFileSync(process.execPath, [join(root, "scripts/build/patches/apply-patch.mjs"), vendor], {
    stdio: "inherit",
  });
  const discovery = join(vendor, "src/path/node-modules-discovery.ts");
  writeFileSync(discovery, removeGlobalNpmProbe(readFileSync(discovery, "utf8"), discovery));
  normalizeVendorImports(vendor);
  cpSync(join(root, "src/authority/authority-guard.ts"), join(output, "authority-guard.ts"));
  cpSync(
    join(root, "src/authority/managed-block-observer.ts"),
    join(output, "managed-block-observer.ts"),
  );
  const scratch = readFileSync(join(root, "src/authority/managed-scratch.ts"), "utf8");
  const oldRoot = '"./node_modules/@gotgenes/pi-permission-system/';
  assert.equal(scratch.split(oldRoot).length, 3, "Managed scratch import-layout drift");
  writeFileSync(join(output, "managed-scratch.ts"), scratch.replaceAll(oldRoot, '"./vendor/'));
  writeFileSync(
    join(output, "package.json"),
    JSON.stringify({ private: true, type: "module" }) + "\n",
  );
  writeFileSync(
    join(output, "index.ts"),
    `// Generated private authority; every consumer imports this same entry.
import { getPackageDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { packageRoot, protectionResources } from "../../bin/runtime-support.mjs";
import { initializeManagedResourceProtection, getManagedResourceProtection } from "./vendor/src/policy/managed-resource-protection.ts";
import permissions from "./vendor/src/index.ts";
import { guardSingleAuthority } from "./authority-guard.ts";
import { createManagedBlockObserver } from "./managed-block-observer.ts";
import { installManagedScratch } from "./managed-scratch.ts";
import { captureRequestedBashCommand, hardenNonGitInput, hardenStaticFileInput, recordManagedInput } from "./vendor/src/access-intent/bash/managed-read-policy.ts";
import { bindRebaseEditorGate, prepareKeepRebaseMessage } from "../extensions/lib/git-rebase-editor.ts";
import { originalBashDeny, rebaseStaticDeny } from "../extensions/static-safety-guard.ts";
import { getPermissionsService } from "./vendor/src/service.ts";
export { getPermissionsService };
const { subscribeManagedBlocks, wrapManagedBlocks } = createManagedBlockObserver(getPermissionsService);
export { subscribeManagedBlocks };
export { initializeManagedResourceProtection, getManagedResourceProtection };
export default function (pi: ExtensionAPI) {
  // Standalone authority loads (including normal Pi) get the same immutable
  // floor. Internal children may request only an already-covered subset.
  initializeManagedResourceProtection(protectionResources({}, process.env, packageRoot, getPackageDir()));
  const managedPi = wrapManagedBlocks(pi);
  guardSingleAuthority(managedPi);
  managedPi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") return;
    // Before the original deny and every hardener: the gate judges static
    // allows on this private requested text, never a model-supplied field.
    captureRequestedBashCommand(event.input);
    if (typeof event.input.command === "string") {
      const reason = originalBashDeny(event.input.command, ctx);
      if (reason) return { block: true, reason };
    }
    const rebaseEditor = prepareKeepRebaseMessage(event);
    if (rebaseEditor === false) return { block: true, reason: "No trusted fixed Git rebase editor is available on this host. Stop and report this; do not try alternate spellings." };
    if (rebaseEditor) {
      const { source, command } = rebaseEditor;
      const audit = recordManagedInput(event.input, source, command, [{ text: source }]);
      if (source !== command) managedPi.appendEntry("managed-git-rebase-editor", audit);
      return;
    }
    const audit = await hardenNonGitInput(event.input, ctx.cwd);
    if (audit) managedPi.appendEntry("managed-git-read", audit);
  });
  installManagedScratch(managedPi, hardenStaticFileInput);
  permissions(managedPi, bindRebaseEditorGate, rebaseStaticDeny);
}
`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  prepareAuthority();
