import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, executableFixture, listTools } from "./bridge-client.js";

let directory: string;
let env: NodeJS.ProcessEnv;
const worktree = "name:runner";
const terminal = "term_shell";
const exact = ["--environment", "local", "--terminal", terminal];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "agent-bridge-orca-operations-"));
  env = { ORCA_BIN: executableFixture("orca-operations", directory), BRIDGE_TEST_OPERATIONS_DIR: directory };
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

function invocations() {
  const log = join(directory, "calls");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]) : [];
}

test("runs shell input once and returns only its cursor-paged output", async () => {
  env.BRIDGE_TEST_OPERATIONS_MODE = "page";
  const command = "printf '%s\\n' \"one's text\"\nprintf '%s' '  last line'";
  expect(await call("orca_run", { worktree, terminal, command }, env)).toBe("one's text\n  last line");
  const calls = invocations();
  expect(calls.filter((args) => args[1] === "send")).toHaveLength(1);
  expect(calls.find((args) => args[1] === "wait")?.slice(0, 8)).toEqual([
    "terminal", "wait", ...exact, "--for", "exit",
  ]);
  expect(calls.filter((args) => args[1] === "read").length).toBeGreaterThan(3);
});

test("reports a nonzero command result with its output", async () => {
  const result = await call("orca_run", { worktree, terminal, command: "printf 'bad input\\n' >&2; exit 3" }, env);
  expect(result).toMatch(/exited with status 3/i);
  expect(result).toContain("bad input\n");
});

test("times out an unfinished shell command without sending it again", async () => {
  env.BRIDGE_TEST_OPERATIONS_MODE = "never-completes";
  expect(await call("orca_run", { worktree, terminal, command: "sleep 5", timeout_ms: 350 }, env))
    .toMatch(/timed out.*may still be running/i);
  expect(invocations().filter((args) => args[1] === "send")).toHaveLength(1);
});

test("reads completed output when the final Orca wait slice times out", async () => {
  env.BRIDGE_TEST_OPERATIONS_MODE = "finish-at-deadline";
  expect(await call("orca_run", { worktree, terminal, command: "printf done", timeout_ms: 350 }, env)).toBe("done");
});

test("propagates an Orca wait failure and keeps command delivery single-shot", async () => {
  env.BRIDGE_TEST_OPERATIONS_MODE = "wait-error";
  expect(await call("orca_run", { worktree, terminal, command: "printf x" }, env)).toMatch(/terminal handle is stale/i);
  expect(invocations().filter((args) => args[1] === "wait")).toHaveLength(1);
  expect(invocations().filter((args) => args[1] === "send")).toHaveLength(1);
});

test("rejects an Orca agent pane before sending a shell command", async () => {
  expect(await call("orca_run", { worktree, terminal: "term_agent", command: "printf x" }, env)).toMatch(/shell terminal/i);
  expect(invocations().map(([group, action]) => `${group} ${action}`)).toEqual(["worktree show", "terminal list"]);
});

test("switches the selected terminal and reports an unconfirmed switch", async () => {
  expect(JSON.parse(await call("orca_switch_tab", { worktree, terminal }, env)).result.focus.navigated).toBe(true);
  expect(invocations().at(-1)).toEqual(["terminal", "switch", ...exact, "--json"]);
  env.BRIDGE_TEST_OPERATIONS_MODE = "no-window";
  expect(await call("orca_switch_tab", { worktree, terminal }, env)).toMatch(/could not confirm/i);
});

test.each([
  ["orca_close_tab", ["--tab"]],
  ["orca_stop_agent", []],
] as const)("requires confirmation and scopes %s to the requested terminal", async (tool, flags) => {
  const tools = (await listTools(env)).tools;
  expect(tools.find(({ name }) => name === tool)?.inputSchema.properties.confirmed).toBeDefined();
  expect(await call(tool, { worktree, terminal: "term_agent" }, env)).toContain("needs the user's explicit approval");
  expect(invocations()).toEqual([]);
  await call(tool, { worktree, terminal: "term_agent", confirmed: true }, env);
  expect(invocations().at(-1)).toEqual([
    "terminal", "close", "--environment", "local", "--terminal", "term_agent", ...flags, "--json",
  ]);
});

test("refuses implicit targets, ambiguous worktrees, and terminals outside the worktree", async () => {
  expect(await call("orca_run", { worktree: "current", terminal, command: "printf x" }, env)).toMatch(/explicit worktree/i);
  expect(await call("orca_switch_tab", { worktree, terminal: "active" }, env)).toMatch(/explicit terminal/i);
  expect(invocations()).toEqual([]);
  expect(await call("orca_switch_tab", { worktree: "branch:shared", terminal }, env)).toMatch(/ambiguous worktree/i);
  expect(await call("orca_close_tab", { worktree, terminal: "term_elsewhere", confirmed: true }, env)).toMatch(/not found in worktree/i);
  expect(invocations().map(([group, action]) => `${group} ${action}`)).toEqual(["worktree show", "worktree show", "terminal list"]);
});

test("sets worktree metadata and resolves the parent in its own environment", async () => {
  await call("orca_worktree_set", { worktree, display_name: "Runner", status: "in-review", unread: false, parent_worktree: "name:parent" }, env);
  expect(invocations()).toEqual([
    ["worktree", "show", "--worktree", "name:runner", "--json"],
    ["worktree", "show", "--worktree", "name:parent", "--json"],
    ["worktree", "set", "--environment", "local", "--worktree", "id:repo::/checkout/runner",
      "--display-name", "Runner", "--workspace-status", "in-review", "--read",
      "--parent-worktree", "id:parent-repo::/checkout/parent", "--parent-environment", "paired", "--json"],
  ]);
});

test("clears the worktree name and parent with explicit flags", async () => {
  await call("orca_worktree_set", { worktree, display_name: "", no_parent: true }, env);
  expect(invocations().at(-1)).toEqual([
    "worktree", "set", "--environment", "local", "--worktree", "id:repo::/checkout/runner", "--display-name", "", "--no-parent", "--json",
  ]);
});

test("refuses empty or conflicting metadata updates before changing anything", async () => {
  expect(await call("orca_worktree_set", { worktree }, env)).toMatch(/at least one metadata field/i);
  expect(await call("orca_worktree_set", { worktree, no_parent: true, parent_worktree: "name:parent" }, env)).toMatch(/parent_worktree.*no_parent/i);
  expect(invocations()).toEqual([]);
});
