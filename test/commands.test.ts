import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { call, executableFixture, listTools, rpc, server } from "./bridge-client.js";

let directory: string;
let env: NodeJS.ProcessEnv;

function configure(config: object) {
  const path = join(directory, `config-${Math.random().toString(36).slice(2)}.yaml`);
  writeFileSync(path, stringify(config));
  return { ...env, AGENTIC_VOICE_RELAY_CONFIG: path };
}

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "ab-commands-"));
  env = { ORCA_BIN: executableFixture("fake-orca", directory), AGENTIC_VOICE_RELAY_DEFAULT_AGENT: undefined, AGENTIC_VOICE_RELAY_HOME: directory };
});
afterAll(() => {
  if (directory) rmSync(directory, { recursive: true, force: true });
});

const commands = {
  standup: {
    description: "Summarize running tasks.",
    triggers: ["standup", "what's everyone doing"],
    prompt: "Call tasks, then summarize each one in a sentence.",
  },
  "add-dark-mode": {
    description: "Start dark mode in a project.",
    triggers: ["add dark mode in <project>"],
    params: { project: "Orca project name", agent: { description: "Agent ID", optional: true } },
    tool: "orca_start_task",
    args: { project: "{project}", prompt: "Add dark mode in {project}.", agent: "{agent}" },
  },
  "close-tab": {
    description: "Close a terminal tab.",
    params: { worktree: "Worktree selector", terminal: "Terminal handle" },
    tool: "orca_close_tab",
    args: { worktree: "{worktree}", terminal: "{terminal}" },
  },
};

test("appends custom instructions and lists command phrases", async () => {
  const settings = configure({ instructions: "Answer in one sentence.\nNever start more than three tasks.", commands });
  const { instructions } = await rpc<{ instructions: string }>("initialize", {}, settings);
  expect(instructions).toContain("orca_start_task");
  expect(instructions).toContain("Never start more than three tasks.");
  expect(instructions).toContain('- standup: Summarize running tasks. Phrases: "standup", "what\'s everyone doing".');

  const replaced = await rpc<{ instructions: string }>("initialize", {},
    configure({ instructions: "Only use tasks.", instructionsMode: "replace" }));
  expect(replaced.instructions).toBe("Only use tasks.");
});

test("publishes commands as tools and runs them", async () => {
  const settings = configure({ commands });
  const { tools } = await listTools(settings);
  const fix = tools.find(({ name }) => name === "add-dark-mode") as unknown as {
    description: string; inputSchema: { required: string[] }; annotations: { readOnlyHint: boolean };
  };
  expect(fix.description).toContain('Use when the user says "add dark mode in <project>".');
  expect(fix.inputSchema.required).toEqual(["project"]);
  expect(fix.annotations.readOnlyHint).toBe(false);
  expect(tools.filter(({ name }) => name === "bridge_adapters")).toHaveLength(1);

  expect(await call("standup", {}, settings)).toBe("Call tasks, then summarize each one in a sentence.");
  const started = JSON.parse(await call("add-dark-mode", { project: "chattable" }, settings));
  expect(started.echo).toEqual([
    "worktree", "create", "--repo", "id:repo-chattable", "--name", "add-dark-mode-in-chattable",
    "--no-parent", "--agent", "claude", "--prompt", "Add dark mode in chattable.", "--json",
  ]);
  const override = JSON.parse(await call("add-dark-mode", { project: "chattable", agent: "codex" }, settings));
  expect(override.echo).toContain("codex");
  expect(await call("close-tab", { worktree: "w", terminal: "t" }, settings)).toStartWith("Not run");
});

test("refuses commands that preset approval or point at unknown tools", () => {
  const start = (config: object) => spawnSync("node", [server], {
    env: { ...process.env, ...configure(config) },
    input: '{"jsonrpc":"2.0","id":1,"method":"ping"}\n',
    encoding: "utf8",
  });
  const approval = start({ commands: { bad: { description: "x", tool: "orca_close_tab", args: { confirmed: true } } } });
  expect(approval.status).not.toBe(0);
  expect(approval.stderr).toContain("commands.bad.args.confirmed");

  const placeholder = start({ commands: { bad: { description: "x", prompt: "Check {project}" } } });
  expect(placeholder.stderr).toContain("Undeclared param {project}");

  const unknown = start({ commands: { bad: { description: "x", tool: "nope" } } });
  expect(unknown.status).not.toBe(0);
  expect(unknown.stderr).toContain('Invalid command "bad" in bridge config: unknown tool nope.');

  const missing = start({ commands: { bad: { description: "x", tool: "check_in" } } });
  expect(missing.stderr).toContain("args must set target for check_in.");

  const mistyped = start({ commands: { bad: {
    description: "x", params: { n: "Lines" }, tool: "check_in", args: { target: "app", lines: "{n}" },
  } } });
  expect(mistyped.stderr).toContain("check_in expects lines to be integer.");

  const collision = start({ commands: { tasks: { description: "x", prompt: "y" } } });
  expect(collision.stderr).toContain("tool tasks is already registered");
});
