import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Document, parseDocument } from "yaml";
import * as z from "zod";

const nonblank = z.string().regex(/\S/, "Expected a nonblank string");

export const orcaProjectSchema = z.strictObject({
  defaultAgent: z.string().trim().min(1).optional().describe("Orca agent ID for this project."),
  launchCommand: nonblank.optional().describe("Shell command run in the worktree through your login shell, with the prompt appended as one argument. Functions and aliases from your shell config work."),
  worktreeRoot: nonblank.optional().describe("Parent directory for new worktrees. <name> or {name} places the task slug."),
});

export type OrcaProjectConfig = z.infer<typeof orcaProjectSchema>;

const placeholder = /\{([A-Za-z_][\w-]*)\}/g;

export function placeholders(text: string) {
  return [...text.matchAll(placeholder)].map((match) => match[1]);
}

export const commandParamSchema = z.union([
  nonblank,
  z.strictObject({ description: nonblank, optional: z.boolean().optional() }),
]);

export const commandSchema = z.strictObject({
  description: nonblank.describe("What the command does. Shown to Claude as the tool description."),
  triggers: z.array(nonblank).optional().describe("Phrases that should call this command."),
  params: z.record(z.string().regex(/^[A-Za-z_][\w-]*$/, "Expected a param name"), commandParamSchema).optional()
    .describe("String params filled into {name} placeholders. Required unless optional: true."),
  prompt: nonblank.optional().describe("Text returned to Claude to follow. Appended to the tool output when tool is set."),
  tool: nonblank.optional().describe("Existing bridge or adapter tool to run."),
  args: z.record(z.string(), z.unknown()).optional().describe("Arguments for tool. confirmed can't be preset."),
}).superRefine((command, ctx) => {
  if (!command.prompt && !command.tool) {
    ctx.addIssue({ code: "custom", message: "Expected prompt or tool" });
  }
  if (command.args && !command.tool) {
    ctx.addIssue({ code: "custom", path: ["args"], message: "args requires tool" });
  }
  if (command.args && Object.hasOwn(command.args, "confirmed")) {
    ctx.addIssue({ code: "custom", path: ["args", "confirmed"], message: "Approval can't be preset" });
  }
  const declared = new Set(Object.keys(command.params ?? {}));
  const texts: [string[], string][] = [
    ...(command.prompt ? [[["prompt"], command.prompt] as [string[], string]] : []),
    ...Object.entries(command.args ?? {}).flatMap(([key, value]) =>
      typeof value === "string" ? [[["args", key], value] as [string[], string]] : []),
  ];
  for (const [path, text] of texts) {
    for (const name of placeholders(text)) {
      if (!declared.has(name)) ctx.addIssue({ code: "custom", path, message: `Undeclared param {${name}}` });
    }
  }
});

export type CommandConfig = z.infer<typeof commandSchema>;

export const bridgeConfigSchema = z.strictObject({
  defaultAgent: z.string().trim().min(1).optional().describe("Global Orca agent ID. Defaults to Orca's installed default."),
  projectsRoot: nonblank.optional().describe("Base for relative tmux project names. Defaults to ~/workspace."),
  adaptersDir: nonblank.optional().describe("Directory of compiled adapters."),
  maxOutput: z.number().int().positive().optional().describe("Maximum characters of adapter tool output. Defaults to 20000."),
  binaries: z.record(nonblank, nonblank).optional().describe("Executable name to path."),
  stateFile: nonblank.optional().describe("Task registry file."),
  projects: z.record(nonblank, orcaProjectSchema).optional().describe("Settings per Orca repo name, ID, or path."),
  instructions: nonblank.optional().describe("Text added to the instructions Claude Desktop receives."),
  instructionsMode: z.enum(["append", "replace"]).optional().describe("replace drops the built-in instructions. Defaults to append."),
  commands: z.record(z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/, "Expected a tool name of letters, digits, _ or -"), commandSchema).optional()
    .describe("Voice commands. Each key becomes a tool name."),
});

export type BridgeConfig = z.infer<typeof bridgeConfigSchema>;

const envSettings = {
  defaultAgent: "AGENTIC_VOICE_RELAY_DEFAULT_AGENT",
  projectsRoot: "AGENTIC_VOICE_RELAY_PROJECTS_ROOT",
  adaptersDir: "AGENTIC_VOICE_RELAY_ADAPTERS",
  maxOutput: "AGENTIC_VOICE_RELAY_MAX_OUTPUT",
} as const satisfies Partial<Record<keyof BridgeConfig, string>>;

const envBinaries = {
  claude: "CLAUDE_BIN",
  codex: "CODEX_BIN",
  orca: "ORCA_BIN",
  tmux: "TMUX_BIN",
} as const;

export const legacyConfigEnv = [...Object.values(envSettings), ...Object.values(envBinaries)];

function validateConfig(value: unknown, source: string): BridgeConfig {
  const result = bridgeConfigSchema.safeParse(value);
  if (result.success) return result.data;
  const details = result.error.issues
    .map(({ path, message }) => `${path.length ? path.join(".") + ": " : ""}${message}`)
    .join("; ");
  throw new Error(`Invalid bridge config in ${source}: ${details}`);
}

function expandHome(path: string) {
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

// Config, task registry and the copied app live here. AGENTIC_VOICE_RELAY_HOME moves all three.
export function bridgeHome() {
  return resolve(expandHome(process.env.AGENTIC_VOICE_RELAY_HOME || join(homedir(), ".agentic-voice-relay")));
}

export function bridgeConfigPath(override = process.env.AGENTIC_VOICE_RELAY_CONFIG) {
  return resolve(expandHome(override || join(bridgeHome(), "config.yaml")));
}

interface ConfigFile {
  config: BridgeConfig;
  document: Document;
  exists: boolean;
}

export function readBridgeConfig(path: string, required = false): ConfigFile {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (!required && (error as NodeJS.ErrnoException).code === "ENOENT") {
      return { config: {}, document: new Document({}), exists: false };
    }
    throw error;
  }

  const document = parseDocument(text);
  const issue = document.errors[0] ?? document.warnings[0];
  if (issue) throw new Error(`Invalid YAML in ${path}: ${issue.message}`);
  let raw: unknown;
  try {
    raw = document.contents === null ? {} : document.toJS();
  } catch (error) {
    throw new Error(`Invalid YAML in ${path}`, { cause: error });
  }
  return { config: validateConfig(raw, path), document, exists: true };
}

export function configFromEnvironment(env: NodeJS.ProcessEnv): BridgeConfig {
  const settings = Object.fromEntries(Object.entries(envSettings).flatMap(([key, variable]) => {
    const value = env[variable];
    return value?.trim() ? [[key, key === "maxOutput" ? Number(value) : value]] : [];
  }));
  const binaries = Object.fromEntries(Object.entries(envBinaries).flatMap(([bin, variable]) => {
    const value = env[variable];
    return value?.trim() ? [[bin, value]] : [];
  }));
  return validateConfig({
    ...settings,
    ...(Object.keys(binaries).length ? { binaries } : {}),
  }, "environment variables");
}

export function resolveBinaryPath(value: string, directory: string) {
  return value.includes("/") ? resolve(directory, expandHome(value)) : value;
}

export function resolveConfigPaths(config: BridgeConfig, directory: string): BridgeConfig {
  return {
    ...config,
    ...(config.projectsRoot ? { projectsRoot: resolve(directory, expandHome(config.projectsRoot)) } : {}),
    ...(config.adaptersDir ? { adaptersDir: resolve(directory, expandHome(config.adaptersDir)) } : {}),
    ...(config.stateFile ? { stateFile: resolve(directory, expandHome(config.stateFile)) } : {}),
    ...(config.projects ? {
      projects: Object.fromEntries(Object.entries(config.projects).map(([name, project]) => [
        name, project.worktreeRoot
          ? { ...project, worktreeRoot: resolve(directory, expandHome(project.worktreeRoot)) }
          : project,
      ])),
    } : {}),
    ...(config.binaries ? {
      binaries: Object.fromEntries(Object.entries(config.binaries).map(([bin, value]) => [
        bin, resolveBinaryPath(value, directory),
      ])),
    } : {}),
  };
}

type OptionalSetting = "adaptersDir" | "defaultAgent" | "instructions";
type RuntimeConfig = Required<Omit<BridgeConfig, OptionalSetting>> & Pick<BridgeConfig, OptionalSetting>;

let runtimeConfig: RuntimeConfig | undefined;

export function getBridgeConfig(): RuntimeConfig {
  if (runtimeConfig) return runtimeConfig;
  const path = bridgeConfigPath();
  const { config } = readBridgeConfig(path, Boolean(process.env.AGENTIC_VOICE_RELAY_CONFIG));
  const file = resolveConfigPaths(config, dirname(path));
  const env = resolveConfigPaths(configFromEnvironment(process.env), process.cwd());
  runtimeConfig = {
    defaultAgent: env.defaultAgent ?? file.defaultAgent,
    maxOutput: env.maxOutput ?? file.maxOutput ?? 20000,
    projectsRoot: env.projectsRoot ?? file.projectsRoot ?? join(homedir(), "workspace"),
    adaptersDir: env.adaptersDir ?? file.adaptersDir,
    binaries: { ...file.binaries, ...env.binaries },
    stateFile: file.stateFile ?? join(bridgeHome(), "tasks.yaml"),
    projects: file.projects ?? {},
    instructions: file.instructions,
    instructionsMode: file.instructionsMode ?? "append",
    commands: file.commands ?? {},
  };
  return runtimeConfig;
}

export function getOrcaProjectConfig(...selectors: (string | undefined)[]): OrcaProjectConfig | undefined {
  const projects = getBridgeConfig().projects;
  for (const selector of selectors) {
    if (!selector) continue;
    if (Object.hasOwn(projects, selector)) return projects[selector];
    const name = selector.replace(/^name:/i, "").toLowerCase();
    const matches = Object.keys(projects).filter((key) => key.toLowerCase() === name);
    if (matches.length > 1) throw new Error(`Ambiguous YAML project configuration for "${selector}".`);
    if (matches.length === 1) return projects[matches[0]];
  }
}
