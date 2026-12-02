import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parse } from "yaml";
import { call, executableFixture } from "./bridge-client.js";

const tmuxAvailable = spawnSync("tmux", ["-V"]).status === 0;
let directory: string;
let env: NodeJS.ProcessEnv;
let agent: string;

beforeEach(() => {
  if (!tmuxAvailable) return;
  directory = mkdtempSync("/tmp/ab-tmux-review-");
  agent = executableFixture("fake-agent", directory);
  env = { TMUX: undefined, TMUX_PANE: undefined, TMUX_BIN: undefined, TMUX_TMPDIR: directory, AGENTIC_VOICE_RELAY_HOME: directory,
    CLAUDE_BIN: agent, CODEX_BIN: agent };
  execFileSync("tmux", ["-f", "/dev/null", "start-server", ";", "set-option", "-s", "exit-empty", "off"], {
    env: { ...process.env, ...env },
  });
});
afterEach(() => {
  if (!tmuxAvailable) return;
  spawnSync("tmux", ["kill-server"], { env: { ...process.env, ...env } });
  rmSync(directory, { recursive: true, force: true });
});

async function waitForPane(session: string, text: string) {
  let output = "";
  const deadline = Date.now() + 2_000;
  do {
    output = await call("term_peek", { session }, env);
    if (output.includes(text)) return;
    await delay(20);
  } while (Date.now() < deadline);
  expect(output).toContain(text);
}

test.skipIf(!tmuxAvailable)("preserves a single executable path containing spaces", async () => {
  const executable = join(directory, "agent with spaces.mjs");
  copyFileSync(agent, executable);
  expect(await call("term_start", { project: directory, name: "single", command: [executable] }, env))
    .toContain("Started ab-term-single");
  await waitForPane("single", "Do you want to proceed?");
});

test.skipIf(!tmuxAvailable)("passes a trailing semicolon literally when starting or sending to an agent", async () => {
  expect(await call("claude_start_task", { project: directory, name: "literal", prompt: "Keep this;" }, env))
    .toContain("Started ab-claude-literal");
  await waitForPane("literal", "Task: Keep this;");
  expect(await call("claude_send", { session: "literal", text: "Follow up;" }, env)).toContain("Sent to");
  await waitForPane("literal", "got: Follow up;");
}, 10_000);

test.skipIf(!tmuxAvailable)("refuses an ambiguous short session name", async () => {
  for (const tool of ["claude_start_task", "codex_start_task"]) {
    expect(await call(tool, { project: directory, name: "shared", prompt: "Test" }, env)).toContain("Started");
  }
  expect(await call("term_send", { session: "shared", text: "Hello" }, env)).toContain("Ambiguous tmux session");
});

test.skipIf(!tmuxAvailable)("keeps a live registry record when the pane directory has separators or the caller changes sockets", async () => {
  const project = join(directory, "project|ab|with\nnewline");
  mkdirSync(project);
  expect(await call("claude_start_task", { project, name: "folder", prompt: "Test" }, env)).toContain("Started");
  expect(parse(await call("tasks", {}, env))).toMatchObject([{ name: "folder", worktreePath: project }]);
  execFileSync("tmux", ["rename-session", "-t", "=ab-claude-folder", "renamed"], { env: { ...process.env, ...env } });
  expect(parse(await call("tasks", {}, { ...env, TMUX_TMPDIR: join(directory, "other") }))).toMatchObject([
    { name: "folder", worktreePath: project },
  ]);
});
