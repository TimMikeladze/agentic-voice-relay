import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, executableFixture, rpc } from "./bridge-client.js";

const project = "name:chattable";
const worktree = "name:Chattable task";
const exactWorktree = "id:repo-chattable::/worktrees/chattable";
const branch = { branch: "feature/voice-notes", base_branch: "origin/main" };

let directory: string;
let log: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "ab-orca-targets-"));
  log = join(directory, "orca.log");
  writeFileSync(log, "");
  env = {
    ORCA_BIN: executableFixture("fake-orca", directory),
    AGENTIC_VOICE_RELAY_TEST_ORCA_LOG: log,
    ORCA_ENVIRONMENT: undefined,
    ORCA_PAIRING_CODE: undefined,
  };
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

const invocations = (): string[][] => readFileSync(log, "utf8").trim().split("\n")
  .filter(Boolean).map((line) => JSON.parse(line));

async function expectRefusal(name: string, args: object, message: RegExp) {
  const reply = await rpc<{ content: { text: string }[]; isError?: boolean }>(
    "tools/call", { name, arguments: args }, env,
  );
  expect(reply.isError).toBe(true);
  expect(reply.content[0].text).toMatch(message);
}

test("creates a worktree on the resolved repo with the chosen branch and base", async () => {
  const response = await call("orca_create_worktree", { project, ...branch }, env);
  expect(JSON.parse(response).echo).toEqual([
    "worktree", "create", "--repo", "id:repo-chattable", "--name", "feature-voice-notes",
    "--branch", "feature/voice-notes", "--base-branch", "origin/main", "--no-parent", "--json",
  ]);
  expect(invocations().map((args) => args.slice(0, 2))).toEqual([["repo", "list"], ["worktree", "create"]]);
});

test("fetches the resolved repository before creating the worktree", async () => {
  const upstream = join(directory, "upstream");
  const checkout = join(directory, "checkout");
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const commit = () => git("-C", upstream, "-c", "user.name=Test", "-c", "user.email=fixture@example.test",
    "commit", "--allow-empty", "-m", "Fixture commit");
  git("init", "-b", "main", upstream);
  commit();
  git("clone", upstream, checkout);
  const original = git("-C", checkout, "rev-parse", "origin/main");
  commit();
  const head = git("-C", upstream, "rev-parse", "HEAD");
  expect(original).not.toBe(head);

  const response = await call("orca_create_worktree", { project, ...branch, fetch_first: true }, {
    ...env,
    AGENTIC_VOICE_RELAY_TEST_REPO: checkout,
    GIT_DIR: join(upstream, ".git"),
    GIT_WORK_TREE: upstream,
    GIT_COMMON_DIR: join(upstream, ".git"),
  });
  expect(JSON.parse(response).echo).toContain("id:repo-chattable");
  expect(git("-C", checkout, "rev-parse", "origin/main")).toBe(head);
});

test("stops before creating a worktree when the fetch fails", async () => {
  execFileSync("git", ["init", "-b", "main", directory], { stdio: "ignore" });
  execFileSync("git", ["-C", directory, "remote", "add", "origin", join(directory, "missing")]);
  env.AGENTIC_VOICE_RELAY_TEST_REPO = directory;
  await expectRefusal("orca_create_worktree", { project, ...branch, fetch_first: true }, /fetch.*failed/i);
  expect(invocations().map((args) => args.slice(0, 2))).toEqual([["repo", "list"]]);
});

test("creates a kept-open terminal on the resolved worktree", async () => {
  const response = await call("orca_new_terminal", { worktree, command: "printf 'ready\\n'", title: "Runner", focus: true }, env);
  const args: string[] = JSON.parse(response).echo;
  expect(args).toEqual([
    "terminal", "create", "--environment", "local", "--worktree", exactWorktree,
    "--keep-open", "--command", "printf 'ready\\n'", "--title", "Runner", "--focus", "--json",
  ]);
  expect(JSON.parse(await call("orca_new_terminal", { worktree }, env)).echo).toEqual([
    "terminal", "create", "--environment", "local", "--worktree", exactWorktree, "--keep-open", "--json",
  ]);
});

test("reads a bounded tail after verifying terminal membership", async () => {
  const response = await call("orca_read_terminal", { worktree, terminal: "term_target", lines: 12 }, env);
  expect(JSON.parse(response).echo).toEqual([
    "terminal", "read", "--environment", "local", "--terminal", "term_target", "--limit", "12", "--json",
  ]);
  expect(invocations().map((args) => args.slice(0, 2)))
    .toEqual([["worktree", "show"], ["terminal", "list"], ["terminal", "read"]]);
  expect(invocations()[1]).toContain(exactWorktree);
});

test.each([
  ["orca_create_worktree", "project", branch],
  ["orca_new_terminal", "worktree", {}],
  ["orca_read_terminal", "worktree", { terminal: "term_target", lines: 12 }],
  ["orca_read_terminal", "terminal", { worktree, lines: 12 }],
] as const)("%s requires an explicit %s", async (name, key, args) => {
  await expectRefusal(name, args, new RegExp(key));
  for (const invalid of ["  ", "active", " CURRENT ", "--help"]) {
    await expectRefusal(name, { ...args, [key]: invalid }, new RegExp(key));
  }
  expect(invocations()).toEqual([]);
});

test("refuses a missing or ambiguous project before fetching or creating anything", async () => {
  await expectRefusal("orca_create_worktree", { project: "shared", ...branch, fetch_first: true }, /ambiguous project/i);
  await expectRefusal("orca_create_worktree", { project: "missing", ...branch }, /project.*not found/i);
  expect(invocations().map((args) => args.slice(0, 2))).toEqual([["repo", "list"], ["repo", "list"]]);
});

test("refuses a missing or ambiguous worktree before creating or reading a terminal", async () => {
  await expectRefusal("orca_new_terminal", { worktree: "name:missing" }, /worktree not found/i);
  await expectRefusal("orca_new_terminal", { worktree: "branch:shared" }, /ambiguous/i);
  await expectRefusal("orca_read_terminal", { worktree: "branch:shared", terminal: "term_target", lines: 12 }, /ambiguous/i);
  expect(invocations().map((args) => args.slice(0, 2))).toEqual(Array(3).fill(["worktree", "show"]));
});

test("refuses a terminal from another worktree or one with multiple matches", async () => {
  await expectRefusal("orca_read_terminal", { worktree, terminal: "term_elsewhere", lines: 12 }, /not found in worktree/i);
  await expectRefusal("orca_read_terminal", { worktree, terminal: "term_duplicate", lines: 12 }, /ambiguous terminal/i);
  expect(invocations().map((args) => args.slice(0, 2)))
    .toEqual([["worktree", "show"], ["terminal", "list"], ["worktree", "show"], ["terminal", "list"]]);
});

test("worktree move requires approval before contacting Orca", async () => {
  const result = await call("orca_worktree_move", { worktree: exactWorktree, destination: "/tmp/unused" }, env);
  expect(result).toStartWith("Not run");
  expect(invocations()).toEqual([]);
});

test("passes an inherited local environment as an explicit Orca flag", async () => {
  await call("orca_new_terminal", { worktree }, { ...env, ORCA_ENVIRONMENT: "local" });
  expect(invocations()[0]).toEqual([
    "worktree", "show", "--worktree", worktree, "--environment", "local", "--json",
  ]);
});
