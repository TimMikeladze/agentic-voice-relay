import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOrcaWorktree, worktreeMoveAction } from "../adapters/_orca-worktrees.js";
import type { AdapterContext, CommandResult, Exec } from "../adapters/_types.js";

let directory: string;
let repoPath: string;
let ctx: AdapterContext;
let cliCalls: string[][];
let refreshAvailable: boolean;
let liveTerminal: boolean;
let repoHost: string;

const repoId = "worktree-test-repo";
const result = (stdout: string, stderr = "", code = 0): CommandResult => ({ ok: !code, code, timedOut: false, stdout, stderr });
const orcaReply = (data: unknown) => result(JSON.stringify({ ok: true, result: data }));

const execGit: Exec = (bin, args, options) => new Promise((resolve) => {
  execFile(bin, args, {
    cwd: options?.cwd,
    env: { ...process.env, ...options?.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    encoding: "utf8",
  }, (error, stdout, stderr) => {
    resolve(result(stdout, stderr, error ? (typeof error.code === "number" ? error.code : 1) : 0));
  });
});

async function git(...args: string[]) {
  const reply = await execGit("git", ["-C", repoPath, ...args]);
  if (!reply.ok) throw new Error(reply.stderr);
  return reply.stdout.trim();
}

function worktreeId(path: string) {
  return `${repoId}::${path}`;
}

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), "agentic-voice-relay-worktree-")));
  repoPath = join(directory, "repo");
  await mkdir(repoPath);
  await git("init", "-q", "-b", "main");
  await git("-c", "user.name=Bridge Test", "-c", "user.email=bridge@example.test", "commit", "-q", "--allow-empty", "-m", "base");

  cliCalls = [];
  refreshAvailable = true;
  liveTerminal = false;
  repoHost = "local";
  ctx = {
    which: async (bin) => bin,
    exec: async (bin, args, options) => {
      if (bin === "git") return execGit(bin, args, options);
      cliCalls.push([...args]);
      const [command, subcommand] = args;
      const selector = args[args.indexOf("--worktree") + 1] ?? "";
      if (command === "repo" && subcommand === "list") {
        return orcaReply({ repos: [{ id: repoId, path: repoPath, displayName: "example", kind: "git", hostId: repoHost }] });
      }
      if (command === "worktree" && subcommand === "list") return orcaReply({ worktrees: [], truncated: false });
      if (command === "worktree" && subcommand === "show") {
        const path = selector.startsWith("path:") ? selector.slice(5) : selector.split("::").slice(1).join("::");
        const inventory = await git("worktree", "list", "--porcelain");
        if (!refreshAvailable || !inventory.split("\n").includes(`worktree ${path}`)) {
          return result(JSON.stringify({ ok: false, error: { code: "selector_not_found", message: "selector_not_found" } }), "", 1);
        }
        const id = worktreeId(path);
        return orcaReply({ worktree: { id, repoId, path, hostId: repoHost, displayName: "Example", address: { environment: "local", worktree: `id:${id}` } } });
      }
      if (command === "terminal" && subcommand === "list") return orcaReply({ terminals: liveTerminal ? [{ handle: "term_live" }] : [] });
      if (command === "agent" && subcommand === "list") return orcaReply({ agents: [] });
      if (command === "agent" && subcommand === "launch") {
        return orcaReply({ outcome: { kind: "terminal", handle: "term_example" }, prompt: { outcome: "handed-to-terminal" } });
      }
      if (command === "worktree" && subcommand === "create") return orcaReply({ worktree: { id: "native-worktree" } });
      throw new Error(`Unexpected command in test: ${bin} ${args.join(" ")}`);
    },
  };
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

test("creates a custom-path checkout on the requested branch and base without an agent", async () => {
  const base = await git("rev-parse", "HEAD");
  await git("branch", "release", base);
  await git("remote", "add", "origin", ".");
  await git("-c", "user.name=Bridge Test", "-c", "user.email=bridge@example.test", "commit", "-q", "--allow-empty", "-m", "new main");
  const dest = join(directory, "repo-wt-topic");
  const response = await createOrcaWorktree(ctx, {
    project: "example", name: "topic", branch: "topic/ship", baseBranch: "origin/release", fetchFirst: true, worktreeRoot: join(directory, "repo-wt-<name>"),
  });

  expect(response.result).toMatchObject({ worktree: { id: worktreeId(dest), path: dest } });
  expect(await git("rev-parse", "refs/heads/topic/ship")).toBe(base);
  expect(await git("worktree", "list", "--porcelain")).toContain(`worktree ${dest}`);
  expect(cliCalls.some(([command, subcommand]) => command === "agent" || subcommand === "create")).toBe(false);
});

test("launches an agent in the verified custom path and returns Orca's launch receipt", async () => {
  const dest = join(directory, "tasks", "topic-name");
  const response = await createOrcaWorktree(ctx, {
    project: "example", name: "Topic name", worktreeRoot: join(directory, "tasks", "{name}"), agent: "reviewer", prompt: "Review\nthis change.",
  });

  expect(response.result).toMatchObject({ worktree: { path: dest }, launch: { outcome: { handle: "term_example" } } });
  expect(cliCalls.at(-1)).toEqual([
    "agent", "launch", "--environment", "local", "--worktree", `id:${worktreeId(dest)}`, "--agent", "reviewer", "--prompt", "Review\nthis change.", "--json",
  ]);
});

test("keeps native independent creation when the project has no custom location", async () => {
  await createOrcaWorktree(ctx, { project: "example", name: "topic", branch: "topic/ship", baseBranch: "main" });

  expect(cliCalls.at(-1)).toEqual([
    "worktree", "create", "--repo", `id:${repoId}`, "--name", "topic", "--branch", "topic/ship", "--base-branch", "main", "--no-parent", "--json",
  ]);
});

const move = async (worktree: string, destination: string) => worktreeMoveAction.run!(ctx, { worktree, destination });

test("moves one linked Git worktree, keeps its files, and checks the new Orca address", async () => {
  const source = join(directory, "old path");
  const dest = join(directory, "new path");
  await git("worktree", "add", "-qb", "topic", source, "main");
  await writeFile(join(source, "untracked.txt"), "keep this");

  const response = JSON.parse(await move(`id:${worktreeId(source)}`, dest));

  expect(worktreeMoveAction.needsApproval).toBe(true);
  expect(response.result).toMatchObject({ previousPath: source, worktree: { id: worktreeId(dest), path: dest } });
  expect(await readFile(join(dest, "untracked.txt"), "utf8")).toBe("keep this");
  expect((await git("worktree", "list", "--porcelain")).includes(`worktree ${source}`)).toBe(false);
  expect(cliCalls.at(-1)).toContain(`id:${worktreeId(dest)}`);
});

test("rejects an occupied destination without nesting the checkout into it", async () => {
  const source = join(directory, "source");
  const dest = join(directory, "existing");
  await git("worktree", "add", "-qb", "topic", source, "main");
  await mkdir(dest);

  await expect(move(`path:${source}`, dest)).rejects.toThrow(/already exists/);
  expect(await git("worktree", "list", "--porcelain")).toContain(`worktree ${source}`);
});

test("rejects a Git move receipt for a destination taken by another checkout during the move", async () => {
  const source = join(directory, "source");
  const dest = join(directory, "destination");
  await git("worktree", "add", "-qb", "topic", source, "main");
  const exec = ctx.exec;
  ctx.exec = async (bin, args, options) => {
    if (bin === "git" && args[2] === "worktree" && args[3] === "move") {
      await git("worktree", "add", "-qb", "other", dest, "main");
    }
    return exec(bin, args, options);
  };

  const nested = join(dest, "source");
  await expect(move(`id:${worktreeId(source)}`, dest)).rejects.toThrow(`Git moved ${source} to ${nested}`);
  expect(await git("worktree", "list", "--porcelain")).toContain(`worktree ${nested}`);
});

test("refuses to move the primary checkout or a worktree with a live terminal", async () => {
  const dest = join(directory, "destination");
  await expect(move(`id:${worktreeId(repoPath)}`, dest)).rejects.toThrow(/primary checkout/);
  const source = join(directory, "source");
  await git("worktree", "add", "-qb", "topic", source, "main");
  liveTerminal = true;

  await expect(move(`id:${worktreeId(source)}`, dest)).rejects.toThrow(/live Orca terminals/);
  expect(await git("worktree", "list", "--porcelain")).toContain(`worktree ${source}`);
});

test("reports the Git checkout path if Orca cannot see a newly created worktree", async () => {
  refreshAvailable = false;
  const dest = join(directory, "topic");
  await expect(createOrcaWorktree(ctx, { project: "example", name: "topic", worktreeRoot: directory, agent: "reviewer" }))
    .rejects.toThrow(`Created ${dest} in Git`);
  expect(await git("worktree", "list", "--porcelain")).toContain(`worktree ${dest}`);
  expect(cliCalls.some(([command]) => command === "agent")).toBe(false);
});

test("refuses to touch a checkout Orca assigns to a remote host", async () => {
  const source = join(directory, "source");
  const dest = join(directory, "destination");
  await git("worktree", "add", "-qb", "topic", source, "main");
  repoHost = "ssh:remote";

  await expect(move(`id:${worktreeId(source)}`, dest)).rejects.toThrow(/local Git checkout/);
  await expect(createOrcaWorktree(ctx, { project: "example", name: "destination", worktreeRoot: directory }))
    .rejects.toThrow(/local Git repository/);
  expect(await git("worktree", "list", "--porcelain")).toContain(`worktree ${source}`);
  expect(await git("worktree", "list", "--porcelain")).not.toContain(`worktree ${dest}`);
});
