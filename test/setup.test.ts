import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
      HOME: home, PATH: `${join(home, "bin")}:/usr/bin:/bin`, XDG_CONFIG_HOME: undefined, XDG_DATA_HOME: undefined,
      XDG_STATE_HOME: join(home, "state"), ...env,
    },
  });
}

const desktopConfig = (home: string) => join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");

test("copies the app out of the package and registers a server that starts under a bare environment", () => {
  const { home } = sandbox();
  try {
    const result = runSetup(home, ["--no-install"], { AGENT_BRIDGE_INSTALL_MODE: "copy", PATH: `${process.env.PATH}` });
    expect(result.status).toBe(0);
    const app = join(home, ".local", "share", "agent-bridge", "app");
    expect(readdirSync(app).sort()).toEqual(["README.md", "config.example.yaml", "config.schema.json", "dist", "node_modules", "package.json", "skills"]);
    expect(existsSync(join(app, "dist", "test"))).toBe(false);
    expect(readFileSync(join(home, ".config", "agent-bridge", "config.yaml"), "utf8"))
      .toStartWith(`# yaml-language-server: $schema=file://${app}/config.schema.json\n`);

    const { command, args, env } = JSON.parse(readFileSync(desktopConfig(home), "utf8")).mcpServers["agent-bridge"];
    expect(args).toEqual([join(app, "dist", "server.js")]);
    const probe = spawnSync(command, args, {
      env: { HOME: home, PATH: "/usr/bin:/bin", ...env },
      input: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n',
      encoding: "utf8",
    });
    expect(JSON.parse(probe.stdout).result.tools.map(({ name }: { name: string }) => name)).toContain("check_in");
    expect(readFileSync(join(home, ".claude", "skills", "agent-bridge", "SKILL.md"), "utf8")).toContain("name: agent-bridge");

    // A second run changes nothing and writes no new backup.
    const backups = () => readdirSync(join(home, "Library", "Application Support", "Claude")).length;
    const before = backups();
    expect(runSetup(home, ["--no-install"], { AGENT_BRIDGE_INSTALL_MODE: "copy", PATH: `${process.env.PATH}` }).status).toBe(0);
    expect(backups()).toBe(before);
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
    expect(readFileSync(join(home, ".config", "agent-bridge", "config.yaml"), "utf8")).toContain("standup:");

    const declined = runSetup(home, ["--no-install"]);
    expect(declined.stdout).toContain("Install with: brew install tmux");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);
