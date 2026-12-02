import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { root } from "./bridge-client.js";

const node = spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim();

function sandbox() {
  const home = mkdtempSync(join(tmpdir(), "ab-setup-"));
  const bin = join(home, "bin");
  mkdirSync(bin);
  mkdirSync(join(home, ".claude"));
  return { home, bin };
}

function runSetup(home: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync(node, [join(root, "dist", "cli.js"), "setup", ...args], {
    encoding: "utf8",
    timeout: 20_000,
    env: {
      HOME: home, PATH: `${join(home, "bin")}:/usr/bin:/bin`, XDG_CONFIG_HOME: undefined, XDG_STATE_HOME: undefined,
      AGENTIC_VOICE_RELAY_HOME: undefined, ...env,
    },
  });
}

const desktopConfig = (home: string) => join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");

test("copies the app out of the package and registers a server that starts under a bare environment", () => {
  const { home } = sandbox();
  try {
    const result = runSetup(home, ["--no-install"], { AGENTIC_VOICE_RELAY_INSTALL_MODE: "copy", PATH: `${process.env.PATH}` });
    expect(result.status).toBe(0);
    const app = join(home, ".agentic-voice-relay", "app");
    expect(readdirSync(app).sort()).toEqual(["README.md", "config.example.yaml", "config.schema.json", "dist", "node_modules", "package.json", "skills"]);
    expect(existsSync(join(app, "dist", "test"))).toBe(false);
    expect(readFileSync(join(home, ".agentic-voice-relay", "config.yaml"), "utf8"))
      .toStartWith(`# yaml-language-server: $schema=file://${app}/config.schema.json\n`);

    const { command, args, env } = JSON.parse(readFileSync(desktopConfig(home), "utf8")).mcpServers["agentic-voice-relay"];
    expect(args).toEqual([join(app, "dist", "server.js")]);
    const probe = spawnSync(command, args, {
      env: { HOME: home, PATH: "/usr/bin:/bin", ...env },
      input: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n',
      encoding: "utf8",
    });
    expect(JSON.parse(probe.stdout).result.tools.map(({ name }: { name: string }) => name)).toContain("check_in");
    expect(readFileSync(join(home, ".claude", "skills", "agentic-voice-relay", "SKILL.md"), "utf8")).toContain("name: agentic-voice-relay");

    // A second run changes nothing and writes no new backup.
    const backups = () => readdirSync(join(home, "Library", "Application Support", "Claude")).length;
    const before = backups();
    expect(runSetup(home, ["--no-install"], { AGENTIC_VOICE_RELAY_INSTALL_MODE: "copy", PATH: `${process.env.PATH}` }).status).toBe(0);
    expect(backups()).toBe(before);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);

test("migrates an agent-bridge install: Desktop entry, config, task registry and skill link", () => {
  const { home } = sandbox();
  try {
    const oldConfig = join(home, ".config", "agent-bridge", "config.yaml");
    mkdirSync(dirname(oldConfig), { recursive: true });
    writeFileSync(oldConfig, "projectsRoot: ~/code\n");
    mkdirSync(join(home, ".local", "state", "agent-bridge"), { recursive: true });
    writeFileSync(join(home, ".local", "state", "agent-bridge", "tasks.yaml"), "tasks: []\n");
    mkdirSync(dirname(desktopConfig(home)), { recursive: true });
    writeFileSync(desktopConfig(home), JSON.stringify({ mcpServers: {
      "agent-bridge": { command: "node", args: ["/old/server.js"], env: { AGENT_BRIDGE_CONFIG: oldConfig } },
      other: { command: "x" },
    } }));
    mkdirSync(join(home, ".claude", "skills"));
    symlinkSync("/old/skills/agent-bridge", join(home, ".claude", "skills", "agent-bridge"));

    expect(runSetup(home, ["--no-install"], { PATH: `${process.env.PATH}` }).status).toBe(0);

    const servers = JSON.parse(readFileSync(desktopConfig(home), "utf8")).mcpServers;
    expect(Object.keys(servers).sort()).toEqual(["agentic-voice-relay", "other"]);
    // The old entry pointed at the old default path, so setup moves it to the new default.
    const newConfig = join(home, ".agentic-voice-relay", "config.yaml");
    expect(servers["agentic-voice-relay"].env).toEqual({ AGENTIC_VOICE_RELAY_CONFIG: newConfig });
    expect(readFileSync(newConfig, "utf8")).toContain("projectsRoot: ~/code");
    expect(readFileSync(join(home, ".agentic-voice-relay", "tasks.yaml"), "utf8")).toBe("tasks: []\n");
    expect(existsSync(join(home, ".claude", "skills", "agent-bridge"))).toBe(false);
    expect(lstatSync(join(home, ".claude", "skills", "agentic-voice-relay")).isSymbolicLink()).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);

test("copies the default agent-bridge config to the new path", () => {
  const { home } = sandbox();
  try {
    const oldConfig = join(home, ".config", "agent-bridge", "config.yaml");
    mkdirSync(dirname(oldConfig), { recursive: true });
    writeFileSync(oldConfig, "projectsRoot: ~/code\n");
    expect(runSetup(home, ["--no-install"], { PATH: `${process.env.PATH}` }).status).toBe(0);
    expect(readFileSync(join(home, ".agentic-voice-relay", "config.yaml"), "utf8")).toContain("projectsRoot: ~/code");
    expect(existsSync(oldConfig)).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);

test("--yes installs missing tools with Homebrew and adds the starter command", () => {
  const { home, bin } = sandbox();
  try {
    const log = join(home, "brew.log");
    writeFileSync(join(bin, "brew"), `#!/bin/sh\necho "$@" >> ${log}\n`);
    chmodSync(join(bin, "brew"), 0o755);
    const result = runSetup(home, ["--yes"]);
    expect(result.status).toBe(0);
    const calls = readFileSync(log, "utf8");
    expect(calls).toContain("install tmux\n");
    expect(calls).toContain("install --cask claude-code\n");
    expect(calls).toContain("install --cask codex\n");
    expect(readFileSync(join(home, ".agentic-voice-relay", "config.yaml"), "utf8")).toContain("standup:");

    const declined = runSetup(home, ["--no-install"]);
    expect(declined.stdout).toContain("Install with: brew install tmux");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);
