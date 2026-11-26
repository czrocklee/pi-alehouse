/**
 * Argv-preserving Git invocation parse shared by the static guard and the
 * hard checkpoints (hard-checkpoint.ts).
 * Preserve requested prefix facts for deny-only guards and eligible-ask
 * checkpoints. This parser neither grants permission nor rewrites commands;
 * unknown globals remain conservative. Do not join words and re-lex them.
 */
import { basename } from "node:path";

const KEYWORDS = new Set(["if", "then", "else", "elif", "while", "until", "do", "!", "{"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
// GIT_CONFIG_COUNT/KEY_n/VALUE_n, GIT_CONFIG_PARAMETERS and the config-file
// selectors inject configuration exactly like -c/--config-env.
const GIT_CONFIG_ASSIGNMENT = /^GIT_CONFIG(?:_[A-Za-z0-9_]*)?=/;
const SIMPLE_WRAPPERS = new Set(["command", "builtin", "nohup"]);
// A bounded risk-word inventory for unknown Git global option positions.
// It only helps select eligible-ask checkpoints, never authorizes an operation.
const CHECKPOINT_SUBCOMMANDS = new Set([
  "diff",
  "blame",
  "show",
  "config",
  "push",
  "reset",
  "clean",
  "reflog",
  "branch",
  "tag",
  "checkout",
  "switch",
  "restore",
  "stash",
  "update-ref",
  "filter-branch",
]);
// Selected executable/loader/helper overrides, not an exhaustive environment
// taxonomy. Only model-requested command prefixes are inspected, never the
// operator's inherited process environment. Git config keeps its human checkpoint.
const DANGEROUS_ENVIRONMENT_ASSIGNMENT =
  /^(?:PATH|LD_[A-Za-z0-9_]*|DYLD_[A-Za-z0-9_]*|GIT_EXTERNAL_DIFF|GIT_SSH|GIT_SSH_COMMAND|GIT_ASKPASS|SSH_ASKPASS|GIT_PAGER|PAGER|GIT_EXEC_PATH|GIT_EDITOR|GIT_SEQUENCE_EDITOR|EDITOR|VISUAL|GIT_PROXY_COMMAND)=/;
// Compare only the complete original source, never trimmed text or parsed argv.
export const REBASE_CONTINUE = "git rebase --continue";
export const KEEP_REBASE_MESSAGE_COMMAND = `GIT_EDITOR=true ${REBASE_CONTINUE}`;
export const REBASE_EDITOR_GUIDELINE = `Only when authorized to continue an in-progress rebase and keep its message, use exactly \`${KEEP_REBASE_MESSAGE_COMMAND}\` or \`GIT_EDITOR=true git -C /absolute/worktree rebase --continue\` as a standalone call. Quote the absolute worktree path if needed. Alehouse substitutes a trusted absolute editor; normal Bash and path approvals and denies still apply. If no trusted editor is available, stop and report it.`;

export function parseKeepRebaseMessage(
  source: string | undefined,
): { git: string; worktree?: string } | undefined {
  if (
    source === KEEP_REBASE_MESSAGE_COMMAND ||
    source === `GIT_EDITOR=/bin/true ${REBASE_CONTINUE}`
  )
    return { git: REBASE_CONTINUE };
  if (!source || source.length > 8192) return;
  // Match a single shell word without expansion or concatenation. Preserve
  // its original spelling for execution; decode only for filesystem policy.
  const match =
    /^GIT_EDITOR=true (git -C (?:([a-zA-Z0-9_./+@%=:,-]+)|'([^']+)'|"([^"$`\\!]+)") rebase --continue)$/.exec(
      source,
    );
  if (!match || match[0] !== source) return;
  const worktree = (match[2] ?? match[3] ?? match[4])!;
  if (
    !worktree.startsWith("/") ||
    /[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u.test(worktree) ||
    !worktree
      .slice(1)
      .split("/")
      .every((part) => part && part !== "." && part !== "..")
  )
    return;
  return { git: match[1]!, worktree };
}

export function isKeepRebaseMessageRequest(source: string | undefined): boolean {
  return parseKeepRebaseMessage(source) !== undefined;
}

// These are deny-only projections, never an alternative command to execute.
export function rebaseBashSpellings(source: string, executions: readonly string[]): string[] {
  const request = parseKeepRebaseMessage(source);
  return [
    ...new Set([
      source,
      ...executions,
      REBASE_CONTINUE,
      ...(request?.worktree ? [request.git, `git -C ${request.worktree} rebase --continue`] : []),
    ]),
  ];
}
const QUERY_SUBCOMMANDS = new Set(["status", "log", "show"]);

const GIT_GLOBALS_NONE = new Set([
  "-P",
  "-p",
  "--no-pager",
  "--paginate",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
  "--no-optional-locks",
  "--no-replace-objects",
  "--no-lazy-fetch",
  "--no-advice",
  "--bare",
  "--help",
  "-h",
  "--version",
  "--html-path",
  "--man-path",
  "--info-path",
]);

const GIT_GLOBALS_REQUIRED_LONG = new Set([
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--attr-source",
  "--config-env",
]);

export type GitInvocation = {
  subcommand: string | undefined;
  args: string[];
  unknownGlobals: boolean;
  configOverride: boolean;
  hasEnvironmentAssignments: boolean;
  /** Includes expansions in assignments and wrapper operands stripped below. */
  expansions: boolean;
  /** An operand-taking wrapper (env, timeout, nice, ...) precedes git. */
  wrapped: boolean;
};

function flagsFor(words: string[], expansions?: boolean[]): boolean[] {
  return words.map((_, index) => expansions?.[index] === true);
}

function take(words: string[], expansions: boolean[]): void {
  words.shift();
  expansions.shift();
}

/**
 * Strip keywords, assignments, and wrappers whose flags we can consume.
 * Returns undefined when a wrapper flag is unknown, matching the existing
 * operand-free wrapper boundary: those forms stay on the human path.
 * `wrapped` reports env/timeout/nice/stdbuf/ionice/time: upstream matches
 * those by the wrapper name, so a `git ...` grant never covers them.
 */
export function skipCommandPrefix(
  original: string[],
  originalExpansions?: boolean[],
  observeAssignment?: (word: string) => void,
):
  | {
      words: string[];
      expansions: boolean[];
      wrapped: boolean;
      gitConfigEnvironment: boolean;
      hasEnvironmentAssignments: boolean;
    }
  | undefined {
  const words = [...original];
  const expansions = flagsFor(original, originalExpansions);
  let wrapped = false;
  let gitConfigEnvironment = false;
  let hasEnvironmentAssignments = false;
  const assignment = (word: string) => {
    hasEnvironmentAssignments = true;
    if (GIT_CONFIG_ASSIGNMENT.test(word)) gitConfigEnvironment = true;
    observeAssignment?.(word);
  };
  while (KEYWORDS.has(words[0] ?? "")) take(words, expansions);
  while (words.length && ASSIGNMENT.test(words[0] ?? "")) {
    assignment(words[0]);
    take(words, expansions);
  }

  for (;;) {
    const name = basename(words[0] ?? "");
    if (SIMPLE_WRAPPERS.has(name)) {
      take(words, expansions);
      if (name === "command" && words[0] === "-p") take(words, expansions);
      if (words[0] === "--") take(words, expansions);
      if (words[0]?.startsWith("-")) return undefined;
      continue;
    }
    if (name === "exec") {
      take(words, expansions);
      while (words.length) {
        const word = words[0];
        if (word === "-a" || word === "--argv0") {
          take(words, expansions);
          if (!words.length) return undefined;
          take(words, expansions);
          continue;
        }
        if (word.startsWith("-a") && word.length > 2) {
          take(words, expansions);
          continue;
        }
        if (word.startsWith("--argv0=")) {
          take(words, expansions);
          continue;
        }
        break;
      }
      if (words[0] === "--") take(words, expansions);
      if (words[0]?.startsWith("-")) return undefined;
      continue;
    }
    if (name === "env") {
      wrapped = true;
      take(words, expansions);
      while (words.length) {
        const word = words[0];
        if (word === "--") {
          take(words, expansions);
          break;
        }
        if (
          word === "-S" ||
          word === "--split-string" ||
          word.startsWith("--split-string=") ||
          /^-S./.test(word)
        ) {
          // A split-string payload is not literal executable argv. Do not
          // claim that an unsupported prefix resolves to Git.
          return undefined;
        }
        if (["-i", "--ignore-environment", "-0", "--null"].includes(word)) {
          take(words, expansions);
          continue;
        }
        if (["-u", "--unset", "-C", "--chdir"].includes(word)) {
          take(words, expansions);
          if (!words.length) return undefined;
          take(words, expansions);
          continue;
        }
        if (
          (word.startsWith("-u") && word.length > 2) ||
          word.startsWith("--unset=") ||
          word.startsWith("--chdir=") ||
          (word.startsWith("-C") && word.length > 2)
        ) {
          take(words, expansions);
          continue;
        }
        if (ASSIGNMENT.test(word)) {
          assignment(word);
          take(words, expansions);
          continue;
        }
        if (word.startsWith("-")) return undefined;
        break;
      }
      while (ASSIGNMENT.test(words[0] ?? "")) {
        assignment(words[0]);
        take(words, expansions);
      }
      continue;
    }
    if (name === "timeout") {
      wrapped = true;
      take(words, expansions);
      while (words.length) {
        const word = words[0];
        if (word === "--") {
          take(words, expansions);
          break;
        }
        if (["--preserve-status", "--foreground", "--verbose"].includes(word)) {
          take(words, expansions);
          continue;
        }
        if (["-s", "--signal", "-k", "--kill-after"].includes(word)) {
          take(words, expansions);
          if (!words.length) return undefined;
          take(words, expansions);
          continue;
        }
        if (
          word.startsWith("--signal=") ||
          word.startsWith("--kill-after=") ||
          /^-[sk]./.test(word)
        ) {
          take(words, expansions);
          continue;
        }
        if (word.startsWith("-")) return undefined;
        break;
      }
      if (!words.length) return undefined;
      take(words, expansions);
      continue;
    }
    if (name === "nice") {
      wrapped = true;
      take(words, expansions);
      const word = words[0];
      if (word === "-n" || word === "--adjustment") {
        take(words, expansions);
        if (!words.length) return undefined;
        take(words, expansions);
      } else if (word?.startsWith("--adjustment=") || /^-(?:[0-9]+|n.+)$/.test(word ?? "")) {
        take(words, expansions);
      } else if (word?.startsWith("-") && word !== "--") return undefined;
      if (words[0] === "--") take(words, expansions);
      continue;
    }
    if (name === "stdbuf") {
      wrapped = true;
      take(words, expansions);
      while (words.length) {
        const word = words[0];
        if (word === "--") {
          take(words, expansions);
          break;
        }
        if (["-i", "-o", "-e", "--input", "--output", "--error"].includes(word)) {
          take(words, expansions);
          if (!words.length) return undefined;
          take(words, expansions);
          continue;
        }
        if (
          /^-[ioe]./.test(word) ||
          word.startsWith("--input=") ||
          word.startsWith("--output=") ||
          word.startsWith("--error=")
        ) {
          take(words, expansions);
          continue;
        }
        if (word.startsWith("-")) return undefined;
        break;
      }
      continue;
    }
    if (name === "ionice") {
      wrapped = true;
      take(words, expansions);
      while (words.length) {
        const word = words[0];
        if (word === "--") {
          take(words, expansions);
          break;
        }
        if (["-t", "--ignore"].includes(word)) {
          take(words, expansions);
          continue;
        }
        if (
          [
            "-c",
            "-n",
            "-p",
            "-P",
            "-u",
            "--class",
            "--classdata",
            "--pid",
            "--pgid",
            "--uid",
          ].includes(word)
        ) {
          take(words, expansions);
          if (!words.length) return undefined;
          take(words, expansions);
          continue;
        }
        if (
          /^-[cnpPu]./.test(word) ||
          word.startsWith("--class=") ||
          word.startsWith("--classdata=") ||
          word.startsWith("--pid=") ||
          word.startsWith("--pgid=") ||
          word.startsWith("--uid=")
        ) {
          take(words, expansions);
          continue;
        }
        if (word.startsWith("-")) return undefined;
        break;
      }
      continue;
    }
    if (name === "time") {
      wrapped = true;
      take(words, expansions);
      while (words.length) {
        const word = words[0];
        if (["-a", "--append", "-p", "--portability", "--verbose"].includes(word)) {
          take(words, expansions);
          continue;
        }
        if (["-f", "--format", "-o", "--output"].includes(word)) {
          take(words, expansions);
          if (!words.length) return undefined;
          take(words, expansions);
          continue;
        }
        if (word.startsWith("--format=") || word.startsWith("--output=") || /^-[fo]./.test(word)) {
          take(words, expansions);
          continue;
        }
        if (word === "--") {
          take(words, expansions);
          break;
        }
        if (word.startsWith("-")) return undefined;
        break;
      }
      continue;
    }
    break;
  }
  return { words, expansions, wrapped, gitConfigEnvironment, hasEnvironmentAssignments };
}

/** Selected requested prefixes only for a bounded, recognized Git invocation. */
export function hasDangerousGitEnvironmentPrefix(words: string[]): boolean {
  let dangerous = false;
  const skipped = skipCommandPrefix(words, undefined, (word) => {
    if (DANGEROUS_ENVIRONMENT_ASSIGNMENT.test(word)) dangerous = true;
  });
  return dangerous && skipped !== undefined && basename(skipped.words[0] ?? "") === "git";
}

function consumeGitGlobal(
  word: string,
  next: string | undefined,
): { tokens: number; config: boolean } | "unknown" {
  if (GIT_GLOBALS_NONE.has(word)) return { tokens: 1, config: false };
  if (word === "-C") return next !== undefined ? { tokens: 2, config: false } : "unknown";
  if (word.startsWith("-C") && word.length > 2) return { tokens: 1, config: false };
  if (word === "-c") return next !== undefined ? { tokens: 2, config: true } : "unknown";
  if (word.startsWith("-c") && word.length > 2) return { tokens: 1, config: true };
  if (word === "--exec-path" || word.startsWith("--exec-path="))
    return { tokens: 1, config: false };
  const eq = word.indexOf("=");
  const head = eq === -1 ? word : word.slice(0, eq);
  if (GIT_GLOBALS_REQUIRED_LONG.has(head)) {
    if (eq !== -1) return { tokens: 1, config: head === "--config-env" };
    if (next !== undefined) return { tokens: 2, config: head === "--config-env" };
    return "unknown";
  }
  return "unknown";
}

export function parseGitInvocation(
  original: string[],
  originalExpansions?: boolean[],
): GitInvocation | undefined {
  const skipped = skipCommandPrefix(original, originalExpansions);
  if (!skipped || basename(skipped.words[0] ?? "") !== "git") return undefined;
  const { words } = skipped;
  let index = 1;
  let unknownGlobals = false;
  let configOverride = skipped.gitConfigEnvironment;
  while (index < words.length) {
    const word = words[index];
    if (word === "--") {
      index += 1;
      break;
    }
    if (!word.startsWith("-") || word === "-") break;
    const consumed = consumeGitGlobal(word, words[index + 1]);
    if (consumed === "unknown") {
      unknownGlobals = true;
      break;
    }
    if (consumed.config) configOverride = true;
    index += consumed.tokens;
  }
  let subcommand: string | undefined;
  let args: string[] = [];
  if (unknownGlobals) {
    const rest = words.slice(index);
    const names = rest.filter((word) => word && !word.startsWith("-"));
    subcommand =
      names.find(
        (name) =>
          QUERY_SUBCOMMANDS.has(name.toLowerCase()) ||
          CHECKPOINT_SUBCOMMANDS.has(name.toLowerCase()),
      ) ?? names[0];
    if (subcommand) {
      const at = rest.indexOf(subcommand);
      args = rest.slice(at + 1);
    }
  } else if (index < words.length) {
    subcommand = words[index];
    args = words.slice(index + 1);
  }
  return {
    subcommand,
    args,
    unknownGlobals,
    configOverride,
    hasEnvironmentAssignments: skipped.hasEnvironmentAssignments,
    expansions: flagsFor(original, originalExpansions).some(Boolean),
    wrapped: skipped.wrapped,
  };
}

function mentionsSubcommand(invocation: GitInvocation, names: ReadonlySet<string>): boolean {
  return [invocation.subcommand, ...invocation.args].some(
    (token) => token !== undefined && names.has(token.toLowerCase()),
  );
}

// Git accepts bounded long-option abbreviations. Ambiguous prefixes may also
// checkpoint an eligible ask; this is not proof that Git accepts the spelling.
function isLongOption(arg: string, name: string): boolean {
  const head = arg.split("=", 1)[0] ?? "";
  return head.startsWith("--") && head.length > 2 && name.startsWith(head);
}

// Git accepts options after operands, but never after --. Preserve required
// option DATA, including a value spelling -- or a destructive option. In short
// groups, the remainder after a value-taking flag is DATA, not more flags.
// This is a bounded checkpoint inventory, not a complete Git option parser.
function checkpointArgv(
  args: readonly string[],
  valueFlags: readonly string[] = [],
): {
  options: string[];
  operands: string[];
  hasSeparatedOperands: boolean;
} {
  const options: string[] = [],
    operands: string[] = [];
  let terminated = false,
    hasSeparatedOperands = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!terminated && arg === "--") {
      terminated = true;
      continue;
    }
    if (terminated || !arg.startsWith("-") || arg === "-") {
      operands.push(arg);
      if (terminated) hasSeparatedOperands = true;
      continue;
    }
    if (arg.startsWith("--")) {
      options.push(arg);
      if (!arg.includes("=") && valueFlags.some((flag) => isLongOption(arg, flag))) index += 1;
      continue;
    }
    let option = arg;
    for (let offset = 1; offset < arg.length; offset += 1) {
      if (!valueFlags.includes(`-${arg[offset]}`)) continue;
      option = arg.slice(0, offset + 1);
      if (offset + 1 === arg.length) index += 1;
      break;
    }
    options.push(option);
  }
  return { options, operands, hasSeparatedOperands };
}

function hasForceFlag(options: readonly string[]): boolean {
  return options.some(
    (arg) => isLongOption(arg, "--force") || /^-([A-Za-z]*f[A-Za-z]*)$/.test(arg),
  );
}

function hasExtDiffOrOutput(args: readonly string[]): boolean {
  return args.some(
    (arg) =>
      arg === "--ext-diff" ||
      arg === "--textconv" ||
      arg === "--output" ||
      arg.startsWith("--output="),
  );
}

/** Eligible-ask checkpoint only: not a deny or a second Git authorization matrix. */
export function gitInvocationNeedsHuman(invocation: GitInvocation): boolean {
  const subcommand = invocation.subcommand?.toLowerCase();
  if (invocation.hasEnvironmentAssignments || invocation.configOverride) return true;
  if (subcommand === "show" || subcommand === "config" || subcommand === "push") return true;
  if (
    subcommand === "reset" &&
    checkpointArgv(invocation.args, ["--pathspec-from-file"]).options.some(
      (arg) => isLongOption(arg, "--hard") || isLongOption(arg, "--merge"),
    )
  )
    return true;
  if (subcommand === "clean") {
    const { options } = checkpointArgv(invocation.args, ["-e", "--exclude"]);
    if (
      hasForceFlag(options) ||
      options.some(
        (arg) => /^-[A-Za-z]*i[A-Za-z]*$/.test(arg) || isLongOption(arg, "--interactive"),
      )
    )
      return true;
  }
  if (
    subcommand === "reflog" &&
    ["delete", "expire"].includes((invocation.args[0] ?? "").toLowerCase())
  )
    return true;
  if (subcommand === "checkout") {
    const { options, operands, hasSeparatedOperands } = checkpointArgv(invocation.args, [
      "-b",
      "-B",
      "-U",
      "--unified",
      "--inter-hunk-context",
      "--orphan",
      "--conflict",
      "--pathspec-from-file",
    ]);
    if (
      hasSeparatedOperands ||
      hasForceFlag(options) ||
      options.some(
        // Patch mode can discard hunks from implicit paths using stdin answers.
        (arg) =>
          /^-[A-Za-z]*[Bp][A-Za-z]*$/.test(arg) ||
          isLongOption(arg, "--patch") ||
          isLongOption(arg, "--pathspec-from-file"),
      )
    )
      return true;
    const createsBranch = options.some(
      (arg) => /^-[A-Za-z]*b[A-Za-z]*$/.test(arg) || isLongOption(arg, "--orphan"),
    );
    // A bare operand can be a ref OR a path that discards local edits. Without
    // repository IO we cannot distinguish them; checkpoint conservatively.
    // `checkout -` is the known previous-branch control, not a path discard.
    if (!createsBranch && operands.some((arg) => arg !== "-")) return true;
  }
  if (subcommand === "switch") {
    const { options } = checkpointArgv(invocation.args, [
      "-c",
      "-C",
      "--create",
      "--force-create",
      "--orphan",
      "--conflict",
    ]);
    if (
      hasForceFlag(options) ||
      options.some(
        (arg) =>
          /^-[A-Za-z]*C[A-Za-z]*$/.test(arg) ||
          isLongOption(arg, "--discard-changes") ||
          isLongOption(arg, "--force-create"),
      )
    )
      return true;
  }
  if (subcommand === "restore" || subcommand === "update-ref" || subcommand === "filter-branch")
    return true;
  if (
    subcommand === "stash" &&
    ["clear", "drop"].includes((invocation.args[0] ?? "").toLowerCase())
  )
    return true;
  if (
    subcommand === "branch" &&
    checkpointArgv(invocation.args, [
      "--format",
      "--sort",
      "--points-at",
      "-u",
      "--set-upstream-to",
      "--forked",
      "--delete-merged",
    ]).options.some(
      // --delete-merged consumes an upstream-pattern value, not a branch name.
      (arg) =>
        isLongOption(arg, "--delete") ||
        isLongOption(arg, "--delete-merged") ||
        isLongOption(arg, "--force") ||
        /^-[A-Za-z]*[dDfMC][A-Za-z]*$/.test(arg),
    )
  )
    return true;
  if (
    subcommand === "tag" &&
    checkpointArgv(invocation.args, [
      "--format",
      "--sort",
      "--points-at",
      "-m",
      "--message",
      "-F",
      "--file",
      "-u",
      "--local-user",
      "--trailer",
    ]).options.some(
      (arg) =>
        isLongOption(arg, "--delete") ||
        isLongOption(arg, "--force") ||
        /^-[A-Za-z]*[df][A-Za-z]*$/.test(arg),
    )
  )
    return true;
  if (
    (subcommand === "diff" || subcommand === "log" || subcommand === "show") &&
    hasExtDiffOrOutput(invocation.args)
  ) {
    return true;
  }
  return (
    invocation.unknownGlobals &&
    (mentionsSubcommand(invocation, QUERY_SUBCOMMANDS) ||
      mentionsSubcommand(invocation, CHECKPOINT_SUBCOMMANDS))
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Regex skip list generated from the same globals the argv parser knows, minus -c. */
export const GIT_GLOBAL_OPTIONS_PATTERN = (() => {
  const alternatives: string[] = [];
  for (const name of GIT_GLOBALS_NONE) alternatives.push(escapeRegExp(name));
  alternatives.push(String.raw`-C(?:\s+\S+|\S+)`);
  for (const name of GIT_GLOBALS_REQUIRED_LONG) {
    if (name === "--config-env") continue;
    alternatives.push(`${escapeRegExp(name)}(?:=\\S+|\\s+\\S+)`);
  }
  alternatives.push(String.raw`--exec-path(?:=\S+)?`);
  return `(?:(?:\\s+(?:${alternatives.join("|")})))*`;
})();
