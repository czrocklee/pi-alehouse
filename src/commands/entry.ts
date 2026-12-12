import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

type Registrar = Pick<ExtensionAPI, "registerCommand">;
type Command = Parameters<Registrar["registerCommand"]>[1];
type Entries = Map<string, Command>;
const registrars = new WeakMap<ExtensionAPI, { eager: Registrar; afterDiscovery: Registrar }>();
const scopeKey = Symbol.for("pi-alehouse:commands:scopes:v1");
type Scope = Set<Entries>;

// Independently packed modules need the same scope, but must not share a
// command table across Pi runners (even those opening the same session file).
// Pi 1.10.0 supplies ONE event context per session_start dispatch. Use its
// identity, not a process-global active owner, session ID, path or event bus.
function scopeFor(start: ExtensionContext): Scope {
  const host = globalThis as typeof globalThis & { [scopeKey]?: WeakMap<ExtensionContext, Scope> };
  const scopes = (host[scopeKey] ??= new WeakMap());
  let scope = scopes.get(start);
  if (!scope) scopes.set(start, (scope = new Set()));
  return scope;
}

const usage = "Usage: /alehouse <subcommand> [arguments]";
const subcommand = (direct: string): string | undefined => {
  if (direct === "stats" || direct === "context" || direct === "cost") return direct;
  return /^alehouse-([a-z][a-z0-9-]*)$/.exec(direct)?.[1];
};

/** Register the original Pi command and expose that exact handler to /alehouse.
 * Only explicit product registrations contribute; getCommands is used to
 * detect collisions, never to acquire or invoke another plugin's commands.
 * Plugins can wait for startup discovery before claiming a direct name. */
export function alehouseCommands(
  pi: ExtensionAPI,
  { yieldToPromptTemplates = false } = {},
): Registrar {
  const mode = yieldToPromptTemplates ? "afterDiscovery" : "eager";
  const previous = registrars.get(pi);
  if (previous) return previous[mode];
  // An older or bare host without discovery still gets eager direct commands.
  if (!yieldToPromptTemplates && typeof pi.getCommands !== "function") return pi;

  const entries: Entries = new Map();
  const pending: Entries = new Map();
  const register = (direct: string, command: Command) => {
    pi.registerCommand(direct, command);
    entries.set(direct, command);
  };
  let binding:
    | { scope: Scope; manager: ExtensionContext["sessionManager"]; id: string; cwd: string }
    | undefined;
  let ownsRoot = false;
  const leave = () => {
    binding?.scope.delete(entries);
    binding = undefined;
  };
  const discover = () => {
    try {
      return pi.getCommands();
    } catch {
      // A bare SDK ExtensionRunner can expose the API before command discovery
      // is bound. Leave pending commands unregistered instead of guessing.
      return undefined;
    }
  };
  const available = (scope: Scope) => {
    const canonical = new Set(
      discover()
        ?.filter((c) => c.source === "extension")
        .map((c) => c.name),
    );
    const found = new Map<string, Command>();
    // A peer registering the root late can cause Pi to suffix both roots.
    // Do not run actions through a now-ambiguous root invocation.
    if (!canonical.has("alehouse")) return found;
    const duplicates = new Set<string>();
    for (const group of scope) {
      for (const [direct, command] of group) {
        const name = subcommand(direct);
        if (!name || !canonical.has(direct)) continue;
        if (found.has(name)) duplicates.add(name);
        else found.set(name, command);
      }
    }
    for (const name of duplicates) found.delete(name);
    return new Map([...found].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  };

  pi.on("session_start", (_event, ctx) => {
    leave();
    const listed = discover();
    if (!listed) return;
    for (const [direct, command] of pending) {
      if (listed.some(({ name, source }) => source === "prompt" && name === direct)) continue;
      // Pi resolves extension-extension duplicates itself, but an extension
      // command otherwise intercepts a same-name prompt before it expands.
      register(direct, command);
      // A later start can retry skipped leaves, but Pi keeps registered ones.
      pending.delete(direct);
    }
    const manager = ctx.sessionManager;
    const id = manager?.getSessionId?.();
    if (!id || !ctx.cwd) return;
    const scope = scopeFor(ctx);
    binding = { scope, manager, id, cwd: ctx.cwd };
    scope.add(entries);
    // All factories have loaded; Pi makes a newly registered name visible
    // synchronously to the remaining session_start handlers. Never suffix or
    // replace an existing extension command or prompt template of this name.
    if (ownsRoot || listed.some(({ name }) => /^alehouse(?::\d+)*$/.test(name))) return;
    pi.registerCommand("alehouse", {
      description: "List this session's Alehouse subcommands, or run one by name",
      getArgumentCompletions: (prefix) => {
        if (!binding || /\s/u.test(prefix)) return null;
        return [...available(binding.scope)]
          .filter(([name]) => name.startsWith(prefix))
          .map(([name, command]) => ({
            value: name,
            label: name,
            description: command.description,
          }));
      },
      handler: async (args, context) => {
        if (
          !binding ||
          context.sessionManager !== binding.manager ||
          context.sessionManager.getSessionId() !== binding.id ||
          context.cwd !== binding.cwd
        )
          return;
        const commands = available(binding.scope);
        const input = args.trim();
        const boundary = input.search(/\s/u);
        const name = boundary < 0 ? input : input.slice(0, boundary);
        const command = commands.get(name);
        if (!command) {
          const help = !input || input === "--help";
          const rows = [...commands].map(([name, cmd]) => `  ${name}  ${cmd.description ?? ""}`);
          context.ui.notify(
            [
              ...(help ? [] : ["Unknown or unavailable Alehouse subcommand."]),
              usage,
              ...(rows.length ? rows : ["  (none available)"]),
            ].join("\n"),
            help ? "info" : "warning",
          );
          return;
        }
        // Preserve the command context and await the original action. No
        // synthetic prompt, shell parsing, re-routing or model fallback.
        await command.handler(boundary < 0 ? "" : input.slice(boundary).trimStart(), context);
      },
    });
    ownsRoot = true;
  });
  pi.on("session_shutdown", leave);
  const pair = {
    eager: { registerCommand: register },
    afterDiscovery: {
      registerCommand(direct: string, command: Command) {
        pending.set(direct, command);
      },
    },
  };
  registrars.set(pi, pair);
  return pair[mode];
}
