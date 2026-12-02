import { spawnSync } from "node:child_process";
import {
  constants, accessSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync,
  renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMap } from "yaml";
import * as z from "zod";
import { probeServer } from "./check-config.js";
import {
  bridgeConfigPath, bridgeHome, configFromEnvironment, legacyConfigEnv, readBridgeConfig, resolveConfigPaths,
  type BridgeConfig,
} from "./config.js";
import { bold, dim, green, Prompter, red, yellow, type PromptOptions } from "./prompt.js";

export const packageRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

// ---------- small helpers ----------
const ok = (label: string, detail = "") => console.log(`  ${green("ok")}       ${label}${detail ? dim("  " + detail) : ""}`);
const missing = (label: string, detail = "") => console.log(`  ${yellow("missing")}  ${label}${detail ? dim("  " + detail) : ""}`);
const step = (title: string) => console.log(`\n${bold(title)}`);

export function findExecutable(name: string): string | undefined {
  for (const directory of (process.env.PATH || "").split(delimiter)) {
    if (!directory) continue;
    const path = resolve(directory, name);
    try {
      accessSync(path, constants.X_OK);
      if (statSync(path).isFile()) return path;
    } catch {
      // Continue searching PATH.
    }
  }
}

function replaceFile(path: string, contents: string) {
  const target = existsSync(path) ? realpathSync(path) : path;
  mkdirSync(dirname(target), { recursive: true });
  const stage = mkdtempSync(join(dirname(target), ".agentic-voice-relay-"));
  try {
    const mode = existsSync(target) ? statSync(target).mode & 0o777 : 0o600;
    const temp = join(stage, "config");
    writeFileSync(temp, contents, { mode });
    renameSync(temp, target);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

// ---------- Claude Desktop registration ----------
const canonical = (value: unknown): string => JSON.stringify(value, (_, inner: unknown) =>
  inner && typeof inner === "object" && !Array.isArray(inner)
    ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => a.localeCompare(b)))
    : inner);

const desktopConfigSchema = z.looseObject({
  mcpServers: z.record(z.string(), z.unknown()).nullish(),
});
const desktopBridgeSchema = z.looseObject({
  env: z.record(z.string(), z.string()).nullish(),
}).nullish();

const serverName = "agentic-voice-relay";
const legacyName = "agent-bridge";

export const desktopConfigPath = () => join(homedir(), "Library", "Application Support", "Claude", "claude_desktop_config.json");

function readDesktopConfig(path: string) {
  const original = existsSync(path) ? readFileSync(path, "utf8") : "{}\n";
  try {
    const config = desktopConfigSchema.parse(JSON.parse(original || "{}"));
    const servers = config.mcpServers ??= {};
    // Installs before the rename registered under "agent-bridge"; carry that entry over.
    const legacy = servers[legacyName] !== undefined && servers[serverName] === undefined;
    const existing = desktopBridgeSchema.parse(legacy ? servers[legacyName] : servers[serverName]);
    return { original, config, servers, existing };
  } catch (error) {
    throw new Error(`Invalid Claude Desktop config at ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// ---------- tools ----------
interface Tool {
  label: string;
  find: () => string | undefined;
  brew?: string[];
  hint?: string;
  recommended: boolean;
}

const appPaths = (name: string) => ["/Applications", join(homedir(), "Applications")].map((directory) => join(directory, name));
const findApp = (name: string) => appPaths(name).find((path) => existsSync(path));

function tools(): Tool[] {
  return [
    { label: "Claude Desktop", find: () => findApp("Claude.app"), brew: ["install", "--cask", "claude"], recommended: true },
    { label: "tmux", find: () => findExecutable("tmux"), brew: ["install", "tmux"], recommended: true,
      hint: "needed for the Claude Code, Codex and terminal adapters" },
    { label: "Orca", find: () => findExecutable("orca") ?? ["/usr/local/bin/orca", "/opt/homebrew/bin/orca"].find((path) => existsSync(path)), recommended: false,
      hint: findApp("Orca.app") ? "Orca is installed, but its orca command isn't on PATH. Install Orca's command-line tool from the app." : "install Orca to use the orca_* tools" },
    { label: "Claude Code", find: () => findExecutable("claude"), brew: ["install", "--cask", "claude-code"], recommended: false },
    { label: "Codex", find: () => findExecutable("codex"), brew: ["install", "--cask", "codex"], recommended: false },
  ];
}

async function checkTools(prompt: Prompter, allowInstall: boolean) {
  step("Tools");
  const brew = findExecutable("brew");
  const present = new Set<string>();
  for (const tool of tools()) {
    const found = tool.find();
    if (found) {
      ok(tool.label, found);
      present.add(tool.label);
      continue;
    }
    missing(tool.label, tool.hint ?? "");
    if (!tool.brew) continue;
    const command = ["brew", ...tool.brew].join(" ");
    if (!brew) {
      console.log(dim(`           Install Homebrew from https://brew.sh, then run: ${command}`));
      continue;
    }
    if (!allowInstall) {
      console.log(dim(`           Install with: ${command}`));
      continue;
    }
    if (!await prompt.confirm(`  Install ${tool.label}? Runs: ${command}`, { initial: tool.recommended })) continue;
    const result = spawnSync(brew, tool.brew, { stdio: "inherit" });
    if (result.status === 0 && tool.find()) {
      ok(tool.label, "installed");
      present.add(tool.label);
    } else {
      console.log(red(`  ${command} failed. Run it yourself and then run setup again.`));
    }
  }
  return present;
}

// ---------- install location ----------
function findPackageDir(name: string, from: string): string | undefined {
  for (let directory = from; ; directory = dirname(directory)) {
    const candidate = join(directory, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return candidate;
    if (dirname(directory) === directory) return undefined;
  }
}

function copyDependencies(from: string, target: string, seen = new Set<string>()) {
  const manifest = JSON.parse(readFileSync(join(from, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
  for (const name of Object.keys(manifest.dependencies ?? {})) {
    if (seen.has(name)) continue;
    seen.add(name);
    const source = findPackageDir(name, from);
    if (!source) throw new Error(`Can't find dependency ${name} from ${from}. Run npm install first.`);
    cpSync(realpathSync(source), join(target, "node_modules", name), { recursive: true, dereference: true });
    copyDependencies(realpathSync(source), target, seen);
  }
}

export const appDirectory = () => join(bridgeHome(), "app");

function installApp(): { root: string; copied: boolean } {
  const target = appDirectory();
  const inPlace = existsSync(join(packageRoot, ".git")) && process.env.AGENTIC_VOICE_RELAY_INSTALL_MODE !== "copy";
  if (inPlace) return { root: packageRoot, copied: false };
  if (existsSync(target) && realpathSync(target) === realpathSync(packageRoot)) return { root: target, copied: false };

  mkdirSync(dirname(target), { recursive: true });
  const stage = mkdtempSync(`${target}.new-`);
  try {
    for (const entry of ["package.json", "config.schema.json", "config.example.yaml", "README.md", "dist", "skills"]) {
      const source = join(packageRoot, entry);
      if (!existsSync(source)) continue;
      cpSync(source, join(stage, entry), {
        recursive: true,
        filter: (path) => !path.startsWith(join(packageRoot, "dist", "test")),
      });
    }
    copyDependencies(packageRoot, stage);
    const old = existsSync(target) ? `${target}.old-${process.pid}` : undefined;
    if (old) renameSync(target, old);
    renameSync(stage, target);
    if (old) rmSync(old, { recursive: true, force: true });
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  return { root: target, copied: true };
}

// ---------- config.yaml ----------
const schemaLine = /^# yaml-language-server: \$schema=.*$/m;

const starterCommand = {
  description: "Summarize every running task.",
  triggers: ["standup", "what's everyone doing"],
  prompt: "Call tasks, then check_in on anything waiting on me. One sentence per task.",
};

interface ConfigChoices {
  prompt: Prompter;
  present: Set<string>;
}

async function writeBridgeConfig(path: string, existingEnv: NodeJS.ProcessEnv, schema: string, { prompt, present }: ConfigChoices) {
  const original = existsSync(path) ? readFileSync(path, "utf8") : undefined;
  const { config, document } = readBridgeConfig(path);
  const previous = resolveConfigPaths(configFromEnvironment(existingEnv), process.cwd());
  const overrides = resolveConfigPaths(configFromEnvironment(process.env), process.cwd());
  const binaries = { ...previous.binaries, ...config.binaries, ...overrides.binaries };
  const orca = binaries.orca ?? findExecutable("orca");
  if (orca) binaries.orca = orca;

  const next: BridgeConfig = { ...previous, ...config, ...overrides, binaries };

  if (!next.defaultAgent && present.has("Orca") && prompt.options.interactive && !prompt.options.yes) {
    const agents = [["claude", "Claude Code"], ["codex", "Codex"]] as const;
    next.defaultAgent = await prompt.select("Which agent should Orca start by default?", [
      { value: "", label: "Orca's own default" },
      ...agents.filter(([, label]) => present.has(label)).map(([value, label]) => ({ value, label })),
    ]) || undefined;
  }
  if (!next.projectsRoot) {
    const root = await prompt.text("Where do your projects live?", "~/workspace");
    if (root !== "~/workspace") next.projectsRoot = root;
  }

  for (const key of ["defaultAgent", "projectsRoot", "adaptersDir", "maxOutput"] as const) {
    if (next[key] !== config[key]) document.set(key, next[key]);
  }
  const changedBinaries = Object.entries(binaries).filter(([key, value]) =>
    !config.binaries || !Object.hasOwn(config.binaries, key) || config.binaries[key] !== value,
  );
  if (changedBinaries.length) {
    if (isMap(document.get("binaries"))) {
      for (const [key, value] of changedBinaries) document.setIn(["binaries", key], value);
    } else {
      document.set("binaries", binaries);
    }
  }
  if (!config.commands && await prompt.confirm('Add a "standup" voice command that summarizes running tasks?', { initial: true })) {
    document.set("commands", { standup: starterCommand });
  }

  const line = `# yaml-language-server: $schema=${pathToFileURL(schema).href}`;
  let text = document.toString();
  text = schemaLine.test(text) ? text.replace(schemaLine, line) : `${line}\n${text}`;
  if (text !== original) replaceFile(path, text);
  return { next, changed: text !== original, created: original === undefined };
}

// ---------- migration from agent-bridge ----------
// Copies the old default config and task registry to the new paths. The old files stay in place.
const legacyConfigPath = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), legacyName, "config.yaml");

function migrateLegacyFiles(yamlPath: string) {
  const stateHome = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  const pairs = [
    [legacyConfigPath(), yamlPath],
    [join(stateHome, legacyName, "tasks.yaml"), join(bridgeHome(), "tasks.yaml")],
  ];
  for (const [from, to] of pairs) {
    if (from === to || existsSync(to) || !existsSync(from)) continue;
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to);
    ok("Migrated", `${from} -> ${to}`);
  }
}

// ---------- skill ----------
async function linkSkill(root: string, prompt: Prompter) {
  const skills = join(homedir(), ".claude", "skills");
  const source = join(root, "skills", "agentic-voice-relay");
  const target = join(skills, "agentic-voice-relay");
  if (!existsSync(join(homedir(), ".claude")) || !existsSync(source)) {
    console.log(dim("  Claude Code isn't set up (no ~/.claude). Skipped the agentic-voice-relay skill."));
    return;
  }
  // Earlier versions linked the skill as agent-bridge, and before that a config-only agent-bridge-config.
  for (const name of [legacyName, "agent-bridge-config"]) {
    const legacy = join(skills, name);
    try {
      if (lstatSync(legacy).isSymbolicLink()) rmSync(legacy);
    } catch {
      // No legacy link.
    }
  }
  let stat;
  try { stat = lstatSync(target); } catch { stat = undefined; }
  if (stat?.isSymbolicLink() && resolve(dirname(target), readlinkSync(target)) === source) {
    ok("agentic-voice-relay skill", target);
    return;
  }
  if (stat) {
    const what = stat.isSymbolicLink() ? `a link to ${readlinkSync(target)}` : "a directory";
    if (!await prompt.confirm(`  ${target} is ${what}. Replace it with a link to this install?`, { initial: false })) {
      console.log(dim(`  Kept ${target}.`));
      return;
    }
    rmSync(target, { recursive: true, force: true });
  }
  mkdirSync(skills, { recursive: true });
  symlinkSync(source, target);
  ok("agentic-voice-relay skill", `linked ${target}`);
}

// ---------- verification ----------
function checkOrca(command: string, args: string[], env: NodeJS.ProcessEnv) {
  const request = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "orca_projects" } };
  const { stdout, status } = spawnSync(command, args, {
    env, input: JSON.stringify(request) + "\n", encoding: "utf8", timeout: 65_000,
  });
  try {
    const reply = JSON.parse(stdout) as { result?: { content?: { text: string }[]; isError?: boolean } };
    const text = reply.result?.content?.[0]?.text;
    if (status === 0 && text && !reply.result?.isError && !text.startsWith("Command")) {
      ok("Orca projects");
      console.log(text.split("\n").map((line) => "           " + line).join("\n"));
      return;
    }
    console.log(yellow(`  Orca project list failed: ${text || stdout.trim()}`));
  } catch {
    console.log(yellow(`  Orca project list check returned an invalid MCP response.`));
  }
}

function claudeRunning() {
  return spawnSync("pgrep", ["-x", "Claude"]).status === 0;
}

async function restartClaude(prompt: Prompter) {
  if (!prompt.options.interactive || !claudeRunning()) return false;
  if (!await prompt.confirm("Restart Claude Desktop now to load the bridge?", { initial: true })) return false;
  spawnSync("osascript", ["-e", 'quit app "Claude"']);
  for (let i = 0; i < 40 && claudeRunning(); i++) await new Promise((r) => setTimeout(r, 250));
  spawnSync("open", ["-a", "Claude"]);
  return true;
}

// ---------- setup ----------
export interface SetupOptions extends PromptOptions {
  allowInstall: boolean;
}

export async function setup(options: SetupOptions) {
  if (process.platform !== "darwin") throw new Error("Agentic Voice Relay setup supports macOS only.");
  const prompt = new Prompter(options);
  try {
    console.log(bold("Agentic Voice Relay setup"));

    // Validate both files before changing anything.
    const desktopPath = desktopConfigPath();
    const desktop = readDesktopConfig(desktopPath);
    const env = { ...desktop.existing?.env };
    // A registration that points at the old default config path moves to the new default.
    const registered = [env.AGENTIC_VOICE_RELAY_CONFIG, env.AGENT_BRIDGE_CONFIG].find((path) => path && resolve(path) !== legacyConfigPath());
    const yamlPath = bridgeConfigPath(process.env.AGENTIC_VOICE_RELAY_CONFIG || registered);
    migrateLegacyFiles(yamlPath);
    readBridgeConfig(yamlPath);

    const present = await checkTools(prompt, options.allowInstall);

    step("Install");
    const { root, copied } = installApp();
    ok("Agentic Voice Relay", copied ? `copied to ${root}` : root);
    const server = join(root, "dist", "server.js");

    step("Config");
    const { next, changed, created } = await writeBridgeConfig(yamlPath, env, join(root, "config.schema.json"), { prompt, present });
    ok(yamlPath, created ? "created" : changed ? "updated" : "unchanged");

    step("Claude Desktop");
    for (const variable of legacyConfigEnv) delete env[variable];
    delete env.AGENT_BRIDGE_CONFIG;
    env.AGENTIC_VOICE_RELAY_CONFIG = yamlPath;
    const registration = { ...desktop.existing, command: process.execPath, args: [server], env };
    if (canonical(desktop.servers[serverName]) !== canonical(registration) || desktop.servers[legacyName] !== undefined) {
      desktop.servers[serverName] = registration;
      delete desktop.servers[legacyName];
      mkdirSync(dirname(desktopPath), { recursive: true });
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      writeFileSync(`${desktopPath}.bak.${timestamp}`, desktop.original, { flag: "wx", mode: 0o600 });
      replaceFile(desktopPath, JSON.stringify(desktop.config, null, 2) + "\n");
      ok("Registered agentic-voice-relay", desktopPath);
    } else {
      ok("Registered agentic-voice-relay", "unchanged");
    }

    step("Skill");
    await linkSkill(root, prompt);

    step("Check");
    // Desktop starts servers with a minimal PATH, so check under one.
    const probeEnv = { HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", ...env };
    const probe = probeServer(process.execPath, [server], probeEnv);
    if (!probe.ok) throw new Error(`The bridge failed to start:\n${probe.error}`);
    ok("Bridge starts", `${probe.tools.length} tools`);
    if (next.binaries?.orca) checkOrca(process.execPath, [server], { ...process.env, ...env });

    const restarted = await restartClaude(prompt);
    console.log(`\n${green("Done.")} ${restarted ? "Claude Desktop restarted." : "Quit and reopen Claude Desktop to load the bridge."}`);
    console.log(`Then say or type "What's running?" in Claude Desktop.`);
    console.log(dim(`Settings: ${yamlPath}\nCheck after editing: node ${join(root, "dist", "cli.js")} check`));
  } finally {
    prompt.close();
  }
}
