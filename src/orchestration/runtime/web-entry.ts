import assert from "node:assert/strict";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { bridgedUrl, type HostModules } from "./host-module-bridge.ts";

/** pi-web-access's default export: registers tools and lifecycle handlers. */
export type WebFactory = (pi: ExtensionAPI) => void | Promise<void>;
export type WebModuleLoader = (specifier: string) => Promise<unknown>;

/** Return the native namespace, with SDK and TypeBox imports bound to the
 * host's modules rather than resolved by Node outside Pi's Jiti loader. */
export function nativeWebLoader(modules: HostModules): WebModuleLoader {
  return async (specifier) => {
    const { nativeImport } = await import("../../shared/native-import.mjs");
    return nativeImport(bridgedUrl(specifier, modules));
  };
}

export function requireWebFactory(module: unknown): WebFactory {
  const factory = (module as { default?: unknown } | undefined)?.default;
  assert(typeof factory === "function", "pi-web-access has no extension factory");
  return factory as WebFactory;
}
