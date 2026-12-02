import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { setTimeout as delay } from "node:timers/promises";
import { call, executableFixture } from "./bridge-client.js";

let directory: string;
let env: NodeJS.ProcessEnv;
let tmuxEnv: NodeJS.ProcessEnv | undefined;

beforeAll(() => {
  // Keep the socket path short enough for macOS and isolate it from the user's tmux server.
  directory = mkdtempSync("/tmp/ab-test-");
  const agent = executableFixture("fake-agent", directory);
  mkdirSync(join(directory, "projects", "chattable"), { recursive: true });
  env = {
    CLAUDE_BIN: agent,
    CODEX_BIN: agent,
    AGENTIC_VOICE_RELAY_PROJECTS_ROOT: join(directory, "projects"),
    TMUX_TMPDIR: directory,
    AGENTIC_VOICE_RELAY_HOME: directory,
    TMUX: undefined,
    TMUX_PANE: undefined,
    TMUX_BIN: undefined,
  };
  if (spawnSync("tmux", ["-V"]).status === 0) {
    tmuxEnv = { ...process.env, ...env };
    execFileSync("tmux", ["-f", "/dev/null", "start-server", ";", "set-option", "-s", "exit-empty", "off"], {
      env: tmuxEnv,
    });
  }
});
afterAll(() => {
  if (tmuxEnv) spawnSync("tmux", ["kill-server"], { env: tmuxEnv });
  if (directory) rmSync(directory, { recursive: true, force: true });
});

test("asks Claude in print mode from the project folder", async () => {
  expect(await call("claude_ask", { project: "chattable", prompt: "what is this?" }, env))
    .toBe("answer to: what is this? (cwd chattable)");
});

test("returns the answer from Codex exec", async () => {
  expect(await call("codex_ask", { project: "chattable", prompt: "summarize" }, env)).toBe("final: summarize");
});

test("rejects an unknown relative project", async () => {
  expect(await call("claude_start_task", { project: "nope", prompt: "x" }, env)).toContain("No project folder");
});

async function waitForStatus(tool: string, expected: string) {
  const deadline = Date.now() + 2_500;
  let status: string;
  do {
    status = await call(tool, {}, env);
    if (status.includes(expected)) return status;
    await delay(30);
  } while (Date.now() < deadline);
  throw new Error(`Expected "${expected}" from ${tool}, received "${status}"`);
}

test.skipIf(spawnSync("tmux", ["-V"]).status !== 0)("starts, inspects, replies to, and stops isolated tmux agents", async () => {
  const marker = join(directory, "unexpected-file");
  const prompt = `run tests; touch ${marker} $(id)`;
  expect(await call("claude_start_task", { project: "chattable", prompt }, env)).toContain("ab-claude-chattable");
  expect(await call("codex_start_task", { project: "chattable", prompt: "add dark mode", name: "dark-mode" }, env))
    .toContain("ab-codex-dark-mode");
  expect(await call("term_start", {
    project: "chattable", command: [executableFixture("fake-agent", directory), "hello"], name: "generic",
  }, env)).toContain("ab-term-generic");

  const status = await waitForStatus("term_status", "waiting on you");
  expect(status).toContain("claude-chattable");
  expect(status).toContain("codex-dark-mode");
  expect(status).toContain("term-generic");
  expect(await call("claude_status", {}, env)).not.toContain("codex-dark-mode");
  expect(await call("claude_peek", { session: "chattable" }, env)).toContain(prompt);
  expect(existsSync(marker)).toBe(false);

  expect(await call("claude_send", { session: "chattable", text: "y" }, env)).toContain("Sent to ab-claude-chattable");
  expect(await waitForStatus("claude_status", "working on it")).toContain("running");
  expect(await call("claude_start_task", { project: "chattable", prompt: "x" }, env)).toContain("already exists");
  expect(await call("codex_stop", { session: "dark-mode" }, env)).toStartWith("Not run");
  expect(await call("term_status", {}, env)).toContain("codex-dark-mode");
  const tasks = parse(await call("tasks", {}, env));
  expect(tasks.map(({ app }: { app: string }) => app)).toEqual(["claude", "codex", "term"]);
  const checked = parse(await call("check_in", { target: "generic", lines: 8 }, env));
  expect(checked).toMatchObject({ app: "term", project: "chattable", state: "waiting on you" });
  expect(checked.output.join("\n")).toContain("Do you want to proceed?");
  expect(await call("check_in", { target: "chattable" }, env)).toContain("Multiple sessions");
  expect(await call("codex_stop", { session: "dark-mode", confirmed: true }, env)).toBe("Stopped ab-codex-dark-mode.");
  expect(await call("term_status", {}, env)).not.toContain("codex-dark-mode");
  expect(parse(await call("tasks", {}, env)).map(({ app }: { app: string }) => app)).toEqual(["claude", "term"]);
}, 10_000);
