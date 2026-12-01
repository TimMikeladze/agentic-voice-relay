import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Document, parseDocument } from "yaml";
import * as z from "zod";

const nonblank = z.string().regex(/\S/, "Expected a nonblank string");

export const orcaProjectSchema = z.strictObject({
  defaultAgent: z.string().trim().min(1).optional(),
  launchCommand: nonblank.optional(),
  worktreeRoot: nonblank.optional(),
});

export type OrcaProjectConfig = z.infer<typeof orcaProjectSchema>;

export const bridgeConfigSchema = z.strictObject({
  defaultAgent: z.string().trim().min(1).optional(),
  projectsRoot: nonblank.optional(),
  adaptersDir: nonblank.optional(),
  maxOutput: z.number().int().positive().optional(),
  binaries: z.record(nonblank, nonblank).optional(),
  stateFile: nonblank.optional(),
  projects: z.record(nonblank, orcaProjectSchema).optional(),
});

export type BridgeConfig = z.infer<typeof bridgeConfigSchema>;

const envSettings = {
  defaultAgent: "AGENT_BRIDGE_DEFAULT_AGENT",
  projectsRoot: "AGENT_BRIDGE_PROJECTS_ROOT",
  adaptersDir: "AGENT_BRIDGE_ADAPTERS",
  maxOutput: "AGENT_BRIDGE_MAX_OUTPUT",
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

export function bridgeConfigPath(override = process.env.AGENT_BRIDGE_CONFIG) {
  const directory = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return resolve(expandHome(override || join(directory, "agent-bridge", "config.yaml")));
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

type RuntimeConfig = Required<Omit<BridgeConfig, "adaptersDir" | "defaultAgent">> & Pick<BridgeConfig, "adaptersDir" | "defaultAgent">;

let runtimeConfig: RuntimeConfig | undefined;

export function getBridgeConfig(): RuntimeConfig {
  if (runtimeConfig) return runtimeConfig;
  const path = bridgeConfigPath();
  const { config } = readBridgeConfig(path, Boolean(process.env.AGENT_BRIDGE_CONFIG));
  const file = resolveConfigPaths(config, dirname(path));
  const env = resolveConfigPaths(configFromEnvironment(process.env), process.cwd());
  runtimeConfig = {
    defaultAgent: env.defaultAgent ?? file.defaultAgent,
    maxOutput: env.maxOutput ?? file.maxOutput ?? 20000,
    projectsRoot: env.projectsRoot ?? file.projectsRoot ?? join(homedir(), "workspace"),
    adaptersDir: env.adaptersDir ?? file.adaptersDir,
    binaries: { ...file.binaries, ...env.binaries },
    stateFile: file.stateFile ?? resolve(expandHome(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state")), "agent-bridge", "tasks.yaml"),
    projects: file.projects ?? {},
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
