import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";
import { executableFixture, root, server } from "./bridge-client.js";

test("migrates bridge settings to YAML and preserves the rest of Claude's registration", () => {
  const home = mkdtempSync(join(tmpdir(), "ab-install-"));
  try {
    const directory = join(home, "Library", "Application Support", "Claude");
    mkdirSync(directory, { recursive: true });
    const config = join(directory, "claude_desktop_config.json");
    const otherServer = { command: "/usr/bin/true", args: [] };
    const previous = JSON.stringify({ mcpServers: {
      other: otherServer,
      "agentic-voice-relay": { command: "/old/node", args: ["/old/server.mjs"], env: {
        AGENTIC_VOICE_RELAY_DEFAULT_AGENT: "claude", AGENTIC_VOICE_RELAY_PROJECTS_ROOT: "/projects",
        CLAUDE_BIN: "/old/claude", CUSTOM_SETTING: "keep",
      } },
    } });
    writeFileSync(config, previous);
    const orca = executableFixture("fake-orca", home);
    const env = {
      ...process.env, HOME: home, AGENTIC_VOICE_RELAY_HOME: undefined, ORCA_BIN: orca,
      AGENTIC_VOICE_RELAY_CONFIG: undefined, AGENTIC_VOICE_RELAY_DEFAULT_AGENT: undefined,
      AGENTIC_VOICE_RELAY_PROJECTS_ROOT: undefined, CLAUDE_BIN: undefined,
    };
    const install = (environment: NodeJS.ProcessEnv) => execFileSync("node", [join(root, "dist", "cli.js"), "setup"], {
      encoding: "utf8", env: environment, timeout: 4_000,
    });
    const output = install(env);
    const registered = JSON.parse(readFileSync(config, "utf8")).mcpServers;
    expect(registered.other).toEqual(otherServer);
    const bridge = registered["agentic-voice-relay"];
    expect(realpathSync(bridge.command)).toBe(realpathSync(execFileSync("node", ["-p", "process.execPath"], {
      encoding: "utf8",
    }).trim()));
    expect(bridge.args).toEqual([server]);
    const yamlPath = join(home, ".agentic-voice-relay", "config.yaml");
    expect(bridge.env).toEqual({ AGENTIC_VOICE_RELAY_CONFIG: yamlPath, CUSTOM_SETTING: "keep" });
    const modeline = `# yaml-language-server: $schema=${pathToFileURL(join(root, "config.schema.json")).href}\n`;
    expect(readFileSync(yamlPath, "utf8")).toStartWith(modeline);
    expect(parse(readFileSync(yamlPath, "utf8"))).toEqual({
      defaultAgent: "claude", projectsRoot: "/projects", binaries: { claude: "/old/claude", orca },
    });
    expect(output).toContain("Chattable");

    const backup = readdirSync(directory).find((file) => file.startsWith("claude_desktop_config.json.bak."));
    expect(backup).toBeDefined();
    expect(readFileSync(join(directory, backup!), "utf8")).toBe(previous);

    writeFileSync(yamlPath, "# My config\ndefaultAgent: opencode\nprojectsRoot: /projects\n" +
      "instructions: |\n  Keep replies short.\n  Ask before starting tasks.\n" +
      "commands:\n  standup:\n    description: Summarize tasks.\n    prompt: Call tasks.\n");
    install(env);
    expect(parse(readFileSync(yamlPath, "utf8")).defaultAgent).toBe("opencode");

    install({ ...env, AGENTIC_VOICE_RELAY_DEFAULT_AGENT: "codex" });
    const updated = readFileSync(yamlPath, "utf8");
    expect(updated).toStartWith(modeline);
    expect(updated.split("yaml-language-server").length).toBe(2);
    expect(updated).toContain("# My config");
    expect(updated).toContain("instructions: |\n  Keep replies short.\n  Ask before starting tasks.\n");
    expect(parse(updated)).toEqual({
      defaultAgent: "codex", projectsRoot: "/projects", binaries: { orca },
      instructions: "Keep replies short.\nAsk before starting tasks.\n",
      commands: { standup: { description: "Summarize tasks.", prompt: "Call tasks." } },
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("rejects a malformed desktop registration before writing files", () => {
  const home = mkdtempSync(join(tmpdir(), "ab-install-invalid-"));
  try {
    const directory = join(home, "Library", "Application Support", "Claude");
    mkdirSync(directory, { recursive: true });
    const config = join(directory, "claude_desktop_config.json");
    const original = '{"mcpServers":[]}';
    writeFileSync(config, original);
    const result = spawnSync("node", [join(root, "dist", "cli.js"), "setup"], {
      env: { ...process.env, HOME: home, AGENTIC_VOICE_RELAY_HOME: undefined, AGENTIC_VOICE_RELAY_CONFIG: undefined },
      encoding: "utf8",
      timeout: 4_000,
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("mcpServers");
    expect(readFileSync(config, "utf8")).toBe(original);
    expect(readdirSync(directory)).toEqual(["claude_desktop_config.json"]);
    expect(readdirSync(home)).toEqual(["Library"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
