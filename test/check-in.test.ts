import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { taskRegistrySchema } from "../state.js";
import { call, executableFixture, rpc } from "./bridge-client.js";

let directory: string;
let registry: string;
let env: NodeJS.ProcessEnv;
const worktree = "name:Chattable task";
const terminal = "term_target";
const rows = () => taskRegistrySchema.parse(parse(readFileSync(registry, "utf8")));

beforeEach(() => {
  directory = realpathSync(mkdtempSync(join(tmpdir(), "ab-check-in-")));
  registry = join(directory, "tasks.yaml");
  env = {
    ORCA_BIN: executableFixture("fake-orca", directory),
    AGENTIC_VOICE_RELAY_HOME: directory,
    AGENTIC_VOICE_RELAY_TEST_TASKS: "1",
    AGENTIC_VOICE_RELAY_DEFAULT_AGENT: undefined,
    ORCA_ENVIRONMENT: undefined,
    ORCA_PAIRING_CODE: undefined,
    AGENTIC_VOICE_RELAY_TEST_ORCA_LOG: join(directory, "orca.log"),
  };
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

function config(settings: object) {
  const path = join(directory, "config.yaml");
  writeFileSync(path, stringify(settings));
  env.AGENTIC_VOICE_RELAY_CONFIG = path;
}

test("records each Orca start and accepted send and reports observed delivery", async () => {
  const prompt = "Add dark mode";
  const start = await call("orca_start_task", { project: "Chattable", prompt, name: "verify" }, env);
  expect(JSON.parse(start).result.launch.outcome.handle).toBe(terminal);
  expect(rows()[0]).toMatchObject({
    app: "orca", project: "Chattable", name: "verify", agent: "claude", prompt,
    worktreePath: "/worktrees/chattable", session: { transport: "orca", terminal, environment: "local" },
  });
  const send = (text: string, state?: string) => call("orca_send", { worktree, terminal, text, wait_seconds: 3 }, {
    ...env, AGENTIC_VOICE_RELAY_TEST_SEND: state,
  });
  expect(parse(await send("Keep the current colors"))).toMatchObject({ accepted: true, pickedUp: true });
  expect(parse(await send("Follow the system theme", "pending"))).toMatchObject({ accepted: true, pickedUp: false });
  expect(parse(await send("Do not record", "refused"))).toMatchObject({ accepted: false, pickedUp: false });
  expect(rows().map(({ prompt }) => prompt)).toEqual([prompt, "Keep the current colors", "Follow the system theme"]);
  const commands: string[][] = readFileSync(env.AGENTIC_VOICE_RELAY_TEST_ORCA_LOG!, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  expect(commands.filter((x) => x[0] === "terminal" && x[1] === "send")).toHaveLength(3);
  expect(commands.some((x) => x.includes("--wait-submit") && x.includes("3"))).toBe(true);
});

test("lists live status and checks in by project, name, or id with cleaned output", async () => {
  await call("orca_start_task", { project: "Chattable", prompt: "Add dark mode", name: "verify" }, env);
  const [row] = rows();
  const unread = { ...env, AGENTIC_VOICE_RELAY_TEST_UNREAD: "1" };
  expect(parse(await call("tasks", {}, unread))[0]).toMatchObject({
    id: row.id, state: "working", status: "waiting on you", title: "Checking the change",
  });
  expect(await call("orca_status", { project: "Chattable" }, unread)).toContain("waiting on you");
  expect(await call("orca_status", {}, env)).toContain("Specify exactly one");
  expect(await call("orca_status", { project: "shared" }, env)).toContain("Ambiguous project");
  expect(await call("orca_status", { worktree }, { ...env, AGENTIC_VOICE_RELAY_TEST_AGENT_STATE: "blocked" })).toContain("waiting on you");
  for (const target of ["chattable", "verify", row.id]) {
    const reply = parse(await call("check_in", { target, lines: 2 }, env));
    expect(reply).toMatchObject({ id: row.id, state: "working", output: ["Ran checks", "All checks passed"] });
  }
});

test("a task name selects the latest record in its Orca session", async () => {
  await call("orca_start_task", { project: "Chattable", prompt: "Start checks", name: "verify" }, env);
  await call("orca_send", { worktree, terminal, text: "Review check results" }, env);
  const [start, followUp] = rows();
  writeFileSync(registry, stringify([followUp, start]));

  expect(parse(await call("check_in", { target: "verify" }, env))).toMatchObject({
    id: followUp.id, prompt: "Review check results",
  });
  expect(parse(await call("check_in", { target: start.id }, env))).toMatchObject({ id: start.id });
});

test("prunes gone terminals and preserves entries when Orca is unreachable", async () => {
  await call("orca_start_task", { project: "Chattable", prompt: "Add dark mode" }, env);
  const [row] = rows();
  const unavailable = parse(await call("tasks", {}, { ...env, AGENTIC_VOICE_RELAY_TEST_TERMINAL_LIST_UNAVAILABLE: "1" }));
  expect(unavailable[0].id).toBe(row.id);
  expect(rows()).toHaveLength(1);
  expect(parse(await call("tasks", {}, { ...env, AGENTIC_VOICE_RELAY_TEST_GONE: "1" }))).toEqual([]);
  expect(rows()).toEqual([]);
});

test.each([false, true])("requires Orca host coverage before pruning a missing task (chat: %s)", async (chat) => {
  env.AGENTIC_VOICE_RELAY_TEST_CHAT = chat ? "1" : undefined;
  await call("orca_launch_agent", { worktree, prompt: "Add dark mode" }, env);
  const [row] = rows();
  const gone = { ...env, AGENTIC_VOICE_RELAY_TEST_GONE: "1" };
  for (const scope of [{ AGENTIC_VOICE_RELAY_TEST_OMITTED_HOST: "local" }, { AGENTIC_VOICE_RELAY_TEST_NO_HOST_SCOPE: "1" }]) {
    expect(parse(await call("tasks", {}, { ...gone, ...scope }))[0]).toMatchObject({ id: row.id });
    expect(rows()).toEqual([row]);
  }
  expect(parse(await call("tasks", {}, { ...gone, AGENTIC_VOICE_RELAY_TEST_OMITTED_HOST: "ssh:other" }))).toEqual([]);
  expect(rows()).toEqual([]);
});

test("does not read or prune a registered terminal reported in a different Orca worktree", async () => {
  await call("orca_launch_agent", { worktree, prompt: "Add dark mode" }, env);
  const [row] = rows();
  const checked = await call("check_in", { target: row.id }, { ...env, AGENTIC_VOICE_RELAY_TEST_WRONG_TERMINAL_WORKTREE: "1" });
  expect(checked).toContain("different worktree");
  expect(checked).not.toContain("All checks passed");
  expect(rows()).toEqual([row]);
});

test("finds an Orca terminal by project when the registry has no entry", async () => {
  const reply = parse(await call("check_in", { target: "Chattable" }, env));
  expect(reply).toMatchObject({
    project: "Chattable", state: "working", title: "Checking the change",
    session: { transport: "orca", terminal }, output: ["First line", "Ran checks", "All checks passed"],
  });
  const commands: string[][] = readFileSync(env.AGENTIC_VOICE_RELAY_TEST_ORCA_LOG!, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  expect(commands.find((args) => args[1] === "read")).toContain("60");
  expect(existsSync(registry)).toBe(false);
});

test("checks in on the selected Orca terminal when an untracked project has multiple sessions", async () => {
  const multiple = { ...env, AGENTIC_VOICE_RELAY_TEST_SECOND_TERMINAL: "1" };
  const choice = "orca-terminal:repo-chattable:term_second";
  expect(await call("check_in", { target: "Chattable" }, multiple)).toContain(choice);
  expect(parse(await call("check_in", { target: choice }, multiple))).toMatchObject({
    session: { transport: "orca", terminal: "term_second" }, output: ["Second agent output"],
  });
  expect(await call("check_in", { target: "orca-terminal:repo-shared-a:term_second" }, multiple)).toContain("No live session found");
  expect(await call("check_in", { target: choice }, env)).toContain("No live session found");
  expect(existsSync(registry)).toBe(false);
});

test("finds an existing Orca session in a folder project", async () => {
  expect(parse(await call("check_in", { target: "Chattable" }, { ...env, AGENTIC_VOICE_RELAY_TEST_REPO_KIND: "folder" })))
    .toMatchObject({ project: "Chattable", session: { terminal } });
});

test("requires an explicit worktree and refuses a mismatched handle for follow-up", async () => {
  const error = await rpc<{ content: { text: string }[]; isError?: boolean }>("tools/call", {
    name: "orca_send", arguments: { worktree, terminal: "term_other", text: "Keep the current colors" },
  }, env);
  expect(error.isError).toBe(true);
  expect(error.content[0].text).toContain("not found in worktree");
  expect(await call("orca_send", { terminal, text: "Keep the current colors" }, env)).toContain("Missing required argument: worktree");
  expect(await call("orca_launch_agent", { worktree: "active", prompt: "Add dark mode" }, env)).toContain("explicit worktree");
  expect(existsSync(registry)).toBe(false);
});

test("uses a project's launcher, preserves the prompt, and honors a different agent override", async () => {
  config({ defaultAgent: "codex", projects: { chattable: { defaultAgent: "claude", launchCommand: "project-launch" } } });
  const prompt = "Add 'dark mode'; keep $text";
  const custom = JSON.parse(await call("orca_launch_agent", { worktree, prompt, name: "verify" }, env)).echo;
  expect(custom.slice(0, 2)).toEqual(["terminal", "create"]);
  expect(custom).toContain(`"\${SHELL:-/bin/sh}" -lic 'project-launch "$1"' launchCommand 'Add '\\''dark mode'\\''; keep $text'`);
  const override = JSON.parse(await call("orca_launch_agent", { worktree, prompt, agent: "codex" }, env)).echo;
  expect(override.slice(0, 2)).toEqual(["agent", "launch"]);
  expect(override).toContain("codex");
  expect(override).toContain(prompt);
  expect(rows().map(({ agent }) => agent)).toEqual(["claude", "codex"]);
});

// Runs the line the bridge hands to Orca the way Orca's terminal would, with startup files in a temporary home.
async function runLaunchLine(launchCommand: string, prompt: string, shell: string, shellEnv: NodeJS.ProcessEnv) {
  config({ projects: { chattable: { defaultAgent: "claude", launchCommand } } });
  const { echo } = JSON.parse(await call("orca_launch_agent", { worktree, prompt }, env));
  execFileSync(shell, ["-c", echo[echo.indexOf("--command") + 1]], {
    env: { PATH: process.env.PATH, ...shellEnv }, stdio: "ignore", timeout: 10_000,
  });
}

const launchPrompt = "-Add 'dark mode'; keep $text\nand \"this\" too";
const installedShell = (name: string) => {
  try {
    return execFileSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim();
  } catch {
    return undefined;
  }
};

for (const name of ["zsh", "bash"]) {
  const shell = installedShell(name);
  test.skipIf(!shell)(`resolves ${name} functions and aliases in a launcher and passes the prompt as one argument`, async () => {
    const home = join(directory, "home");
    const received = join(directory, "received");
    mkdirSync(home);
    const definitions = `relay_fn() { printf '%s\\n%s' "$#" "$1" > "${received}"; }\nalias relay_alias=relay_fn\n`;
    if (name === "zsh") {
      writeFileSync(join(home, ".zshrc"), definitions);
    } else {
      writeFileSync(join(home, ".bashrc"), definitions);
      writeFileSync(join(home, ".bash_profile"), ". ~/.bashrc\n");
    }
    // The last launcher is the wrapper a config needed before the bridge ran launchCommand through $SHELL.
    for (const launchCommand of ["relay_fn", "relay_alias", `${name} -ic 'relay_fn "$1"' relay_fn`]) {
      rmSync(received, { force: true });
      await runLaunchLine(launchCommand, launchPrompt, shell!, { SHELL: shell, HOME: home, ZDOTDIR: home });
      expect(readFileSync(received, "utf8")).toBe(`1\n${launchPrompt}`);
    }
  }, 30_000);
}

test("runs a launcher through /bin/sh when SHELL is unset", async () => {
  const received = join(directory, "received");
  const launcher = join(directory, "project-launch");
  writeFileSync(launcher, `#!/bin/sh\nprintf '%s\\n%s' "$#" "$1" > "${received}"\n`);
  chmodSync(launcher, 0o755);
  await runLaunchLine(launcher, launchPrompt, "/bin/sh", { HOME: directory });
  expect(readFileSync(received, "utf8")).toBe(`1\n${launchPrompt}`);
}, 30_000);

test("applies the project worktree template to both create and start_task", async () => {
  const repo = join(directory, "checkout");
  execFileSync("git", ["init", "-b", "main", repo], { stdio: "ignore" });
  execFileSync("git", ["-C", repo, "-c", "user.name=Test", "-c", "user.email=fixture@example.test",
    "commit", "--allow-empty", "-m", "Fixture"], { stdio: "ignore" });
  env.AGENTIC_VOICE_RELAY_TEST_REPO = repo;
  config({ projects: { chattable: { worktreeRoot: "./managed/project-wt-<name>", defaultAgent: "claude", launchCommand: "project-launch" } } });
  const create = JSON.parse(await call("orca_create_worktree", { project: "chattable", branch: "feature/plain", base_branch: "main" }, env));
  expect(create.result.worktree.path).toBe(join(directory, "managed", "project-wt-feature-plain"));
  expect(existsSync(create.result.worktree.path)).toBe(true);
  expect(existsSync(registry)).toBe(false);
  const started = JSON.parse(await call("orca_start_task", {
    project: "chattable", name: "with-agent", prompt: "Inspect", base_branch: "main",
  }, env));
  expect(started.echo.slice(0, 2)).toEqual(["terminal", "create"]);
  const path = join(directory, "managed", "project-wt-with-agent");
  expect(rows()[0].worktreePath).toBe(path);
  expect(started.echo).toContain(`id:repo-chattable::${path}`);
});

test("falls back to terminal metadata when agent inventory is unavailable", async () => {
  const reply = parse(await call("check_in", { target: "Chattable" }, {
    ...env, AGENTIC_VOICE_RELAY_TEST_AGENT_LIST_UNAVAILABLE: "1",
  }));
  expect(reply).toMatchObject({ state: "running", title: "Agent terminal", session: { terminal } });
  expect(existsSync(registry)).toBe(false);
});

test("falls back to the scoped agent handle when terminal inventory is unavailable", async () => {
  const reply = parse(await call("check_in", { target: "Chattable" }, {
    ...env, AGENTIC_VOICE_RELAY_TEST_TERMINAL_LIST_UNAVAILABLE: "1",
  }));
  expect(reply).toMatchObject({ state: "working", title: "Checking the change", session: { terminal } });
});

test("tracks Orca native chats by their session ID and reads the transcript", async () => {
  env.AGENTIC_VOICE_RELAY_TEST_CHAT = "1";
  await call("orca_launch_agent", { worktree, prompt: "Start a chat" }, env);
  const [row] = rows();
  expect(row.session).toMatchObject({ transport: "orca-chat", sessionId: "chat-session" });
  const checked = parse(await call("check_in", { target: row.id }, env));
  expect(checked.output).toEqual(["The chat is working."]);
  expect(readFileSync(env.AGENTIC_VOICE_RELAY_TEST_ORCA_LOG!, "utf8")).toContain("orca_session_id:chat-session");
});

test("refuses an Orca transcript returned for a different chat", async () => {
  env.AGENTIC_VOICE_RELAY_TEST_CHAT = "1";
  await call("orca_launch_agent", { worktree, prompt: "Start a chat" }, env);
  const [row] = rows();
  const checked = await call("check_in", { target: row.id }, { ...env, AGENTIC_VOICE_RELAY_TEST_WRONG_TRANSCRIPT: "1" });
  expect(checked).toContain("different chat");
  expect(checked).not.toContain("The chat is working.");
  expect(rows()).toEqual([row]);
});

test("leaves agent selection unresolved when Orca has multiple agents and no default", async () => {
  const reply = await call("orca_start_task", { project: "Chattable", prompt: "Add dark mode" }, {
    ...env, AGENTIC_VOICE_RELAY_TEST_NO_DEFAULT: "1",
  });
  expect(reply).toContain("Orca did not report a single default");
  expect(existsSync(registry)).toBe(false);
});
