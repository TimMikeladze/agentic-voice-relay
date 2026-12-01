import { spawnSync } from "node:child_process";
import { constants, accessSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMap } from "yaml";
import * as z from "zod";
import {
  bridgeConfigPath, configFromEnvironment, legacyConfigEnv, readBridgeConfig, resolveConfigPaths,
  type BridgeConfig,
} from "./config.js";

const desktopConfigSchema = z.looseObject({
  mcpServers: z.record(z.string(), z.unknown()).nullish(),
});
const desktopBridgeSchema = z.looseObject({
  env: z.record(z.string(), z.string()).nullish(),
}).nullish();

function readDesktopConfig(text: string, path: string) {
  try {
    const config = desktopConfigSchema.parse(JSON.parse(text || "{}"));
    const servers = config.mcpServers ??= {};
    const existing = desktopBridgeSchema.parse(servers["agent-bridge"]);
    return { config, servers, existing };
  } catch (error) {
    throw new Error(`Invalid Claude Desktop config at ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function findExecutable(name: string): string | undefined {
  for (const directory of (process.env.PATH || "").split(delimiter)) {
    const path = resolve(directory, name);
    try {
      accessSync(path, constants.X_OK);
      if (statSync(path).isFile()) return path;
    } catch {
      // Continue searching PATH.
    }
  }
}

function checkOrca(server: string, env: Record<string, string>) {
  const request = {
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "orca_projects" },
  };
  const { stdout, stderr, status, error } = spawnSync(process.execPath, [server], {
    env: { ...process.env, ...env },
    input: JSON.stringify(request) + "\n",
    encoding: "utf8",
    timeout: 65_000,
  });
  if (error || status !== 0) {
    console.warn("Orca project list check failed.", error?.message || stderr.trim());
    return;
  }
  try {
    const reply = JSON.parse(stdout) as { result?: { content?: { text: string }[]; isError?: boolean } };
    const text = reply.result?.content?.[0]?.text;
    if (!text || reply.result?.isError || text.startsWith("Command")) {
      console.warn("Orca project list check failed.", text || stdout.trim());
      return;
    }
    console.log(text);
  } catch {
    console.warn("Orca project list check returned an invalid MCP response.", stdout.trim());
  }
}

function replaceFile(path: string, contents: string) {
  const target = existsSync(path) ? realpathSync(path) : path;
  mkdirSync(dirname(target), { recursive: true });
  const stage = mkdtempSync(join(dirname(target), ".agent-bridge-"));
  try {
    const mode = existsSync(target) ? statSync(target).mode & 0o777 : 0o600;
    const temp = join(stage, "config");
    writeFileSync(temp, contents, { mode });
    renameSync(temp, target);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function migrateBridgeConfig(path: string, existingEnv: NodeJS.ProcessEnv): BridgeConfig {
  const { config, document, exists } = readBridgeConfig(path);
  const previous = resolveConfigPaths(configFromEnvironment(existingEnv), process.cwd());
  const overrides = resolveConfigPaths(configFromEnvironment(process.env), process.cwd());
  const binaries = { ...previous.binaries, ...config.binaries, ...overrides.binaries };
  const orca = binaries.orca ?? findExecutable("orca");
  if (orca) binaries.orca = orca;

  const next: BridgeConfig = {
    ...previous,
    ...config,
    ...overrides,
    binaries,
  };

  let changed = !exists;
  const schema = fileURLToPath(new URL("../config.schema.json", import.meta.url));
  const modeline = ` yaml-language-server: $schema=${pathToFileURL(schema).href}`;
  const comment = document.commentBefore ?? "";
  if (!document.toString().includes("yaml-language-server:")) {
    document.commentBefore = comment ? `${modeline}\n${comment}` : modeline;
    changed = true;
  }
  for (const key of ["defaultAgent", "projectsRoot", "adaptersDir", "maxOutput"] as const) {
    if (next[key] !== config[key]) {
      document.set(key, next[key]);
      changed = true;
    }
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
    changed = true;
  }
  if (changed) replaceFile(path, document.toString());
  return next;
}

const server = fileURLToPath(new URL("./server.js", import.meta.url));
const path = join(homedir(), "Library", "Application Support", "Claude", "claude_desktop_config.json");
const original = existsSync(path) ? readFileSync(path, "utf8") : "{}\n";
const { config, servers, existing } = readDesktopConfig(original, path);
const env = { ...existing?.env };
const yamlPath = bridgeConfigPath(process.env.AGENT_BRIDGE_CONFIG || env.AGENT_BRIDGE_CONFIG);
const bridge = migrateBridgeConfig(yamlPath, env);
for (const variable of legacyConfigEnv) delete env[variable];
env.AGENT_BRIDGE_CONFIG = yamlPath;

servers["agent-bridge"] = {
  ...existing,
  command: process.execPath,
  args: [server],
  env,
};
mkdirSync(dirname(path), { recursive: true });
const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
writeFileSync(`${path}.bak.${timestamp}`, original, { flag: "wx", mode: 0o600 });
replaceFile(path, JSON.stringify(config, null, 2) + "\n");
console.log("Added agent-bridge to", path);
console.log("Bridge settings:", yamlPath);

if (!findExecutable("tmux")) {
  console.log("Install tmux with brew install tmux for the Claude, Codex, and terminal adapters.");
}
if (bridge.binaries?.orca) checkOrca(server, env);

console.log("Quit and reopen Claude Desktop. Then ask \"What's running?\"");
