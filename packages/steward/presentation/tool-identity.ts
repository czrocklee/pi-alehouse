import { singleLineText } from "./plain-text.ts";
import { singleLineToolArgumentText } from "./tool-argument-text.ts";

/** Identifying paths only; no terminal-width or filesystem interpretation. */
export function relativeToolPath(value: string, cwd: string): string {
  const path = singleLineToolArgumentText(value),
    base = singleLineToolArgumentText(cwd);
  return base && path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path;
}

/** Shared argument selection; callers separately bound storage or painted width. */
export function identifyingToolArgs(name: string, args: unknown, cwd: string): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const input = args as Record<string, unknown>;
  const str = (key: string): string | undefined =>
    typeof input[key] === "string" ? input[key] : undefined;
  const path = (key: string): string | undefined => {
    const value = str(key);
    return value ? relativeToolPath(value, cwd) : undefined;
  };
  switch (singleLineText(name)) {
    case "read":
    case "edit":
    case "write":
      return path("path");
    case "ls":
      return path("path") ?? ".";
    case "bash": {
      const command = str("command");
      return command ? singleLineToolArgumentText(command) : undefined;
    }
    case "grep":
    case "find": {
      const pattern = str("pattern");
      if (!pattern) return undefined;
      const glob = str("glob");
      const where = path("path") ?? (glob ? singleLineToolArgumentText(glob) : undefined);
      return `"${singleLineToolArgumentText(pattern)}"${where ? ` in ${where}` : ""}`;
    }
    case "ask_parent": {
      const question = str("question");
      return question ? singleLineToolArgumentText(question) : undefined;
    }
    case "tell_parent": {
      const message = str("message");
      return message ? singleLineToolArgumentText(message) : undefined;
    }
    default:
      return undefined;
  }
}
