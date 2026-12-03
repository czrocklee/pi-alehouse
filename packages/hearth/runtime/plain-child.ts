import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createPowerShellToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  DefaultPackageManager,
  DefaultResourceLoader,
  defineTool,
  getAgentDir,
  SettingsManager,
  type ExtensionAPI,
  type ExtensionContext,
  type ResourceLoader,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { communicationToolNames } from "../tools/communication-tools.ts";
import { parentToolNames } from "../tools/tool-names.ts";
import type { ChildRequest } from "./child-opener.ts";
import { createPlainModelRuntime } from "./plain-model.ts";
import {
  capturePiParentRoute,
  createPiChildOpener,
  isExcludedChildTool,
} from "./pi-child-opener.ts";

type ParentTool = ReturnType<ExtensionAPI["getAllTools"]>[number];
type Loaded = ReturnType<ResourceLoader["getExtensions"]>;

/** Pi's own tools, made for the child's cwd and settings as Pi makes them for
 * every session. */
const PI_TOOLS = new Map<string, (cwd: string, settings: SettingsManager) => ToolDefinition>([
  [
    "read",
    (cwd, settings) =>
      defineTool(
        createReadToolDefinition(cwd, { autoResizeImages: settings.getImageAutoResize() }),
      ),
  ],
  [
    "bash",
    (cwd, settings) =>
      defineTool(
        createBashToolDefinition(cwd, {
          commandPrefix: settings.getShellCommandPrefix(),
          shellPath: settings.getShellPath(),
        }),
      ),
  ],
  ["powershell", (cwd) => defineTool(createPowerShellToolDefinition(cwd))],
  ["edit", (cwd) => defineTool(createEditToolDefinition(cwd))],
  ["write", (cwd) => defineTool(createWriteToolDefinition(cwd))],
  ["grep", (cwd) => defineTool(createGrepToolDefinition(cwd))],
  ["find", (cwd) => defineTool(createFindToolDefinition(cwd))],
  ["ls", (cwd) => defineTool(createLsToolDefinition(cwd))],
]);
const PI_TOOL = "builtin";

/** The name in the nearest package.json above a file, if any. */
function packageName(file: string): string | undefined {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) {
      try {
        const { name } = JSON.parse(readFileSync(manifest, "utf8")) as { name?: unknown };
        return typeof name === "string" ? name : undefined;
      } catch {
        return undefined;
      }
    }
    if (dirname(dir) === dir) return undefined;
  }
}

/** One extension file as Pi gave it, and the file it was when found. */
interface ChildExtensionFile {
  readonly path: string;
  readonly file: string;
}

/** The extension files plain children load, found once when delegation opens,
 * right after Pi loaded the parent's. Pi does not list the files a session
 * actually loaded, so this is what Pi resolves then, not proof of it. */
interface ChildLocation {
  readonly cwd: string;
  readonly agentDir: string;
  readonly projectTrusted: boolean;
}
export type ChildExtensions = ChildLocation &
  ({ readonly files: readonly ChildExtensionFile[] } | { readonly error: string });

const restartHint = "release the Agents, then restart Pi";

/** The real file behind a path and its identity, or undefined when it is gone. */
function fileIdentity(path: string): string | undefined {
  try {
    const real = realpathSync(path);
    const { dev, ino, size, mtimeMs } = statSync(real);
    return JSON.stringify([real, dev, ino, size, mtimeMs]);
  } catch {
    return undefined;
  }
}

/** The extension files Pi loads for a new session in the parent's directory:
 * from settings packages, settings entries and the extension directories, with
 * the parent's project trust, except those of `parentOnlyPackages`. A package
 * Pi would have to install is an error; nothing is installed or updated here.
 * Pi skips missing local paths, and missing packages when offline, for the
 * parent as here. A file Pi found that cannot then be read is an error, never
 * skipped: no child opens without it. Never rejects. */
export async function findChildExtensions(
  ctx: ExtensionContext,
  parentOnlyPackages: readonly string[] = [],
): Promise<ChildExtensions> {
  const parentOnly = new Set(parentOnlyPackages);
  let where: ChildLocation;
  try {
    where = {
      cwd: ctx.cwd,
      agentDir: resolve(getAgentDir()),
      projectTrusted: ctx.isProjectTrusted(),
    };
  } catch {
    return {
      cwd: "",
      agentDir: "",
      projectTrusted: false,
      error: "the parent session is unavailable",
    };
  }
  try {
    const { cwd, agentDir, projectTrusted } = where;
    const packages = new DefaultPackageManager({
      cwd,
      agentDir,
      settingsManager: SettingsManager.create(cwd, agentDir, { projectTrusted }),
    });
    const { extensions } = await packages.resolve(() => Promise.resolve("error"));
    const files: ChildExtensionFile[] = [];
    for (const { path, enabled } of extensions) {
      if (!enabled || !isAbsolute(path)) continue;
      if (parentOnly.size && parentOnly.has(packageName(path) ?? "")) continue;
      const file = fileIdentity(path);
      if (file === undefined)
        return {
          ...where,
          error: `${path} could not be read when delegation opened; ${restartHint}.`,
        };
      files.push({ path, file });
    }
    return { ...where, files };
  } catch (error) {
    return { ...where, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Where a child gets this parent tool: Pi's own tool, or the extension file
 * that registered it. Undefined when a child cannot get it: Hearth's own
 * tools, MCP, and tools from `-e`, an SDK host or an inline factory. */
function childSource(tool: ParentTool): string | undefined {
  if (
    parentToolNames.includes(tool.name) ||
    communicationToolNames.includes(tool.name) ||
    isExcludedChildTool(tool.name) ||
    (tool.exposure !== "direct" && tool.exposure !== "model-only")
  )
    return undefined;
  const { source, path, scope } = tool.sourceInfo;
  if (source === PI_TOOL)
    return PI_TOOLS.has(tool.name) && path === `builtin:${tool.name}` ? PI_TOOL : undefined;
  return scope !== "temporary" && isAbsolute(path) ? path : undefined;
}

/** Role tool names a plain child can get in this parent right now, besides the
 * communication tools every child has: the parent's active tools that a child
 * gets from Pi or from its own copy of the same extension. */
export function plainChildTools(pi: ExtensionAPI): string[] {
  const active = new Set(pi.getActiveTools());
  return pi
    .getAllTools()
    .flatMap((tool) => (active.has(tool.name) && childSource(tool) ? [tool.name] : []));
}

/** Each role tool's source and exposure in the parent, or a refusal. */
function parentSources(pi: ExtensionAPI, names: readonly string[]) {
  const active = new Set(pi.getActiveTools());
  const tools = new Map(pi.getAllTools().map((tool) => [tool.name, tool]));
  return new Map(
    names.map((name) => {
      const tool = tools.get(name);
      const source = tool && active.has(name) ? childSource(tool) : undefined;
      if (!tool || !source) throw new Error(`Plain child tool unavailable in the parent: ${name}`);
      return [name, { source, exposure: tool.exposure }];
    }),
  );
}

/** A child's model always goes through the parent's route (plain-model.ts).
 * Provider and model registrations by its extensions never change that. */
function keepParentRoute(base: Loaded): Loaded {
  base.runtime.pendingProviderRegistrations = [];
  base.runtime.pendingNativeProviderRegistrations = [];
  base.runtime.pendingVirtualModelRegistrations = [];
  return base;
}

/** Pi's own tools for the child, each only where the parent has Pi's own tool
 * too. A tool from an extension comes from the child's copy of that same
 * extension file, never from Pi in its place. */
function childTools(
  sources: ReturnType<typeof parentSources>,
  extensions: Loaded["extensions"],
  cwd: string,
  settings: SettingsManager,
): ToolDefinition[] {
  const tools: ToolDefinition[] = [];
  for (const [name, { source, exposure }] of sources) {
    const [registrar, ...others] = extensions.filter((extension) => extension.tools.has(name));
    const make = PI_TOOLS.get(name);
    if (source === PI_TOOL && make) {
      if (registrar)
        throw new Error(`Plain child cannot get Pi's own ${name}: a child extension replaces it`);
      tools.push({ ...make(cwd, settings), exposure });
    } else if (
      !registrar ||
      others.length ||
      (registrar.path !== source && registrar.resolvedPath !== source)
    )
      throw new Error(`Plain child cannot get ${name} from the parent's extension`);
  }
  return tools;
}

/** A child with the parent's environment: the extension files found when
 * delegation opened (`findChildExtensions`), each still the same file and all
 * loading without error, or no child. Its guards bind it as they bind the
 * parent. Its model goes through the parent's route; no credentials are
 * copied. */
export async function openPlainChild(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  request: ChildRequest,
  {
    extensions: found,
    assertSessionActive,
  }: {
    extensions: ChildExtensions | Promise<ChildExtensions>;
    assertSessionActive?: () => void;
  },
) {
  const communication = new Set(request.communicationTools.map(({ name }) => name));
  const roleTools = request.tools.filter((name) => !communication.has(name));
  const sources = parentSources(pi, roleTools);
  const parentRoute = capturePiParentRoute(ctx);
  const assertCurrent = () => {
    assertSessionActive?.();
    parentRoute.selectModel(request);
    const current = parentSources(pi, roleTools);
    for (const [name, { source, exposure }] of sources) {
      const now = current.get(name);
      if (now?.source !== source || now.exposure !== exposure)
        throw new Error("Plain child parent binding changed");
    }
  };
  assertCurrent();
  const modelRuntime = await createPlainModelRuntime(
    parentRoute.registry,
    request.provider,
    request.model,
    assertCurrent,
  );
  return createPiChildOpener(ctx, {
    modelRuntime,
    assertParentCurrent: assertCurrent,
    // A permission plugin links the child to this parent by these events.
    parentEvents: pi.events,
    async prepare({ cwd, projectTrusted, instructions, runGate, childSkills }) {
      const set = await found;
      if (
        set.cwd !== cwd ||
        set.projectTrusted !== projectTrusted ||
        set.agentDir !== parentRoute.agentDir
      )
        throw new Error("Plain child parent binding changed");
      if ("error" in set)
        throw new Error(`Plain child cannot load the parent's extensions: ${set.error}`);
      for (const { path, file } of set.files)
        if (fileIdentity(path) !== file)
          throw new Error(
            `Plain child cannot load the parent's extensions: ${path} changed or is gone since delegation opened; ${restartHint}.`,
          );
      const settings = pi.getSettings();
      const { compaction, retry, transport, thinkingBudgets, images } = settings;
      const { shellPath, shellCommandPrefix } = settings;
      const settingsManager = SettingsManager.inMemory(
        {
          cacheWarming: "off",
          compaction,
          retry,
          transport,
          thinkingBudgets,
          images,
          shellPath,
          shellCommandPrefix,
        },
        { projectTrusted },
      );
      const resourceLoader = new DefaultResourceLoader({
        cwd,
        agentDir: parentRoute.agentDir,
        settingsManager,
        // Exactly the files found when delegation opened, loaded as given.
        noExtensions: true,
        additionalExtensionPaths: set.files.map(({ path }) => path),
        extensionsOverride: keepParentRoute,
        noContextFiles: true,
        noPromptTemplates: true,
        noThemes: true,
        noSkills: true,
        additionalSkillPaths: childSkills
          ? pi.getCommands().flatMap((cmd) => (cmd.source === "skill" ? [cmd.sourceInfo.path] : []))
          : [],
        // An extension's discovered skills follow the same choice.
        ...(!childSkills && { skillsOverride: () => ({ skills: [], diagnostics: [] }) }),
        systemPrompt: "",
        appendSystemPrompt: [],
        // Pi treats pathname-like prompt inputs as files. The YAML is literal.
        appendSystemPromptOverride: () => [instructions],
        extensionFactories: [runGate],
      });
      await resourceLoader.reload();
      const { extensions, errors, runtime } = resourceLoader.getExtensions();
      try {
        // A file that fails here could be a guard the parent runs.
        const [failed] = errors;
        if (failed)
          throw new Error(
            `Plain child cannot load the parent's extensions: ${failed.path} failed to load; ${restartHint}.`,
          );
        const tools = childTools(sources, extensions, cwd, settingsManager);
        return { resourceLoader, settingsManager, tools };
      } catch (error) {
        // Never bound: retire what the child's extensions set up while loading.
        try {
          runtime.invalidate();
        } catch {
          // The refusal below is the result either way.
        }
        throw error;
      }
    },
  })(request);
}
