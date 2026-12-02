import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { call, executableFixture, listTools, root, server } from "./bridge-client.js";

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "ab-config-"));
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

test("uses the default YAML config for agent selection, project paths, and binaries", async () => {
  const configDirectory = join(directory, "agentic-voice-relay");
  mkdirSync(join(configDirectory, "projects", "chattable"), { recursive: true });
  const agent = executableFixture("fake-agent", directory);
  const orca = executableFixture("fake-orca", directory);
  writeFileSync(join(configDirectory, "config.yaml"), stringify({
    defaultAgent: "claude",
    projectsRoot: "./projects",
    binaries: { claude: agent, orca },
  }));

  const env = {
    AGENTIC_VOICE_RELAY_HOME: configDirectory,
    AGENTIC_VOICE_RELAY_DEFAULT_AGENT: undefined,
    AGENTIC_VOICE_RELAY_PROJECTS_ROOT: undefined,
    CLAUDE_BIN: undefined,
    ORCA_BIN: undefined,
  };
  const { tools } = await listTools(env);
  expect(tools.find(({ name }) => name === "orca_start_task")?.inputSchema.properties.agent.default).toBe("claude");
  expect(await call("claude_ask", { project: "chattable", prompt: "explain" }, env))
    .toBe("answer to: explain (cwd chattable)");
  expect(await call("orca_status", { project: "Chattable" }, env)).toContain("Chattable / main");
});

test("an explicit YAML path supports environment overrides", async () => {
  const path = join(directory, "local.yaml");
  const orca = executableFixture("fake-orca", directory);
  writeFileSync(path, "defaultAgent: claude\nmaxOutput: 16\n");

  const env = { AGENTIC_VOICE_RELAY_CONFIG: path, AGENTIC_VOICE_RELAY_DEFAULT_AGENT: "opencode", ORCA_BIN: orca };
  const { tools } = await listTools(env);
  expect(tools.find(({ name }) => name === "orca_start_task")?.inputSchema.properties.agent.default).toBe("opencode");
  expect(await call("orca_status", { project: "Chattable" }, env)).toStartWith("Chattable / main\n…[truncated");
  expect(await call("orca_status", { project: "Chattable" }, { ...env, AGENTIC_VOICE_RELAY_MAX_OUTPUT: "20000" })).toContain("Chattable / review");
});

test("loads adapters from a path relative to the YAML config", async () => {
  const adapters = join(directory, "custom adapters");
  mkdirSync(adapters);
  executableFixture("legacy-adapter", adapters);
  const path = join(directory, "local.yaml");
  writeFileSync(path, "adaptersDir: ./custom adapters\n");

  expect(await call("legacy_ping", {}, { AGENTIC_VOICE_RELAY_CONFIG: path })).toBe("pong");
});

test("reports the file and invalid fields when YAML config does not match the schema", () => {
  const path = join(directory, "invalid.yaml");
  writeFileSync(path, "maxOutput: forever\nbinaries:\n  orca: true\nprojects:\n  sample:\n    launchCommand: 123\n");
  const result = spawnSync("node", [server], {
    env: { ...process.env, AGENTIC_VOICE_RELAY_CONFIG: path },
    input: '{"jsonrpc":"2.0","id":1,"method":"ping"}\n',
    encoding: "utf8",
  });

  expect(result.status).not.toBe(0);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain(path);
  expect(result.stderr).toContain("maxOutput");
  expect(result.stderr).toContain("binaries.orca");
  expect(result.stderr).toContain("projects.sample.launchCommand");
});

test("the example config loads and the generated JSON Schema covers commands", async () => {
  const env = { AGENTIC_VOICE_RELAY_CONFIG: join(root, "config.example.yaml"), ORCA_BIN: executableFixture("fake-orca", directory) };
  expect(await call("standup", {}, env)).toContain("Call tasks");
  const schema = JSON.parse(readFileSync(join(root, "config.schema.json"), "utf8"));
  expect(schema.additionalProperties).toBe(false);
  expect(schema.properties.commands.additionalProperties.properties.args.description).toContain("confirmed");
});

test("check-config reports commands or the invalid field", () => {
  const check = (path: string) => spawnSync("node", [join(root, "dist", "cli.js"), "check", path], { encoding: "utf8" });
  const ok = check(join(root, "config.example.yaml"));
  expect(ok.status).toBe(0);
  expect(ok.stdout).toContain("Commands: standup, waiting-on-me, fix-ci, fix-tests, fix-bug, update-deps, what-changed");

  const path = join(directory, "bad.yaml");
  writeFileSync(path, "commands:\n  bad:\n    description: x\n    tool: nope\n");
  const bad = check(path);
  expect(bad.status).toBe(1);
  expect(bad.stderr).toContain('Invalid command "bad" in bridge config: unknown tool nope.');
});

test("returns the adapter inventory as YAML inside an MCP response", async () => {
  const inventory = await call("bridge_adapters");
  expect(inventory).toStartWith("- adapter:");
  expect(parse(inventory)).toContainEqual({
    adapter: "orca",
    label: "Orca",
    bin: "orca",
    actions: [
      "status", "projects", "worktrees", "start_task", "launch_agent", "create_worktree", "new_terminal",
      "read_terminal", "terminals", "send", "run", "switch_tab", "close_tab", "stop_agent",
      "worktree_set", "worktree_move", "help",
    ],
  });
});
