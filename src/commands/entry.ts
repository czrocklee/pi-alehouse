import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Pi suffixes duplicate extension commands, but an extension command would
 * intercept a same-name prompt template before Pi could expand it. */
export function alehouseCommands(pi: ExtensionAPI): Pick<ExtensionAPI, "registerCommand"> {
  const pending = new Map<string, Parameters<ExtensionAPI["registerCommand"]>[1]>();
  const stop = pi.on("session_start", () => {
    let listed;
    try {
      listed = pi.getCommands();
    } catch {
      // An SDK runner may not have bound discovery yet. Retry on the next start.
      return;
    }
    if (!listed) return;
    for (const [name, command] of pending) {
      if (listed.some((item) => item.source === "prompt" && item.name === name)) continue;
      pi.registerCommand(name, command);
      pending.delete(name);
    }
    if (!pending.size) stop();
  });
  return {
    registerCommand(name, command) {
      pending.set(name, command);
    },
  };
}
