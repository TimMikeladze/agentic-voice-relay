import { lstat, mkdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as z from "zod";
import { slug } from "./_lib.js";
import { execOrca, explicitTarget, fetchRepo, OrcaCommandError, orcaTextFlag, remoteRepoHost, resolveRepo, resolveWorktree, terminalListSchema, type Repo } from "./_orca-targets.js";
import type { Action, AdapterContext } from "./_types.js";

const localArgs = ["--environment", "local"];
const pathsInUse = new Set<string>();
const gitEnv = {
  GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_COMMON_DIR: undefined, GIT_NAMESPACE: undefined,
  GIT_INDEX_FILE: undefined, GIT_OBJECT_DIRECTORY: undefined, GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
  GIT_PREFIX: undefined,
};

interface CreateOptions {
  project: string;
  repo?: Repo;
  name: string;
  branch?: string;
  baseBranch?: string;
  fetchFirst?: boolean;
  worktreeRoot?: string;
  agent?: string;
  prompt?: string;
}

function requireLocal(operation: string, repo?: Repo) {
  const environment = process.env.ORCA_ENVIRONMENT?.trim();
  if ((environment && environment !== "local") || process.env.ORCA_PAIRING_CODE?.trim()
      || (repo && (!isAbsolute(repo.path) || remoteRepoHost(repo)))) {
    throw new Error(`${operation} requires a local Git repository.`);
  }
}

function git(ctx: AdapterContext, directory: string, ...args: string[]) {
  return ctx.exec("git", ["-C", directory, ...args], { env: gitEnv, timeoutMs: 120000 });
}

function gitError(reply: Awaited<ReturnType<typeof git>>) {
  return reply.stderr.trim() || reply.stdout.trim() || `exit ${reply.code}`;
}

async function localGitRoot(ctx: AdapterContext, path: string) {
  const root = await realpath(path);
  const paths = await git(ctx, root, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--git-dir");
  const [topLevel, common, gitDirectory] = paths.stdout.trimEnd().split("\n");
  if (!paths.ok || !topLevel || !common || !gitDirectory || ![topLevel, common, gitDirectory].every(isAbsolute) || await realpath(topLevel) !== root) {
    throw new Error(`${path} is not a local Git checkout root.`);
  }
  return { root, common: await realpath(common), gitDirectory: await realpath(gitDirectory) };
}

interface GitWorktree {
  path: string;
  branch?: string;
  locked: boolean;
  prunable: boolean;
}

async function gitWorktrees(ctx: AdapterContext, root: string): Promise<GitWorktree[]> {
  const reply = await git(ctx, root, "worktree", "list", "--porcelain", "-z");
  if (!reply.ok) throw new Error(`Could not list Git worktrees in ${root}: ${gitError(reply)}`);
  return reply.stdout.split("\0\0").filter(Boolean).map((record) => {
    const [path, ...fields] = record.split("\0");
    if (!path?.startsWith("worktree ")) throw new Error("Git returned an invalid worktree list.");
    return {
      path: path.slice("worktree ".length),
      branch: fields.find((field) => field.startsWith("branch "))?.slice("branch ".length),
      locked: fields.some((field) => field === "locked" || field.startsWith("locked ")),
      prunable: fields.some((field) => field === "prunable" || field.startsWith("prunable ")),
    };
  });
}

function absolutePath(value: unknown, field: string) {
  const path = typeof value === "string" ? value.trim() : "";
  const expanded = path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
  if (!isAbsolute(expanded) || /[\x00-\x1f]/.test(expanded)) throw new Error(`${field} must be an absolute local path or start with ~/.`);
  return resolve(expanded);
}

function atOrInside(parent: string, path: string) {
  const within = relative(parent, path);
  return within === "" || (!isAbsolute(within) && within !== ".." && !within.startsWith(`..${sep}`));
}

function missingPath(error: unknown) {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}

async function canonicalPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    const parent = dirname(path);
    if (!missingPath(error) || parent === path) throw error;
    return join(await canonicalPath(parent), basename(path));
  }
}

async function requireVacant(path: string) {
  try {
    await lstat(path);
  } catch (error) {
    if (missingPath(error)) return;
    throw error;
  }
  throw new Error(`Destination already exists: ${path}`);
}

async function destinationPath(path: string, common: string) {
  const destination = join(await canonicalPath(dirname(path)), basename(path));
  if (atOrInside(common, destination)) throw new Error(`Destination is inside Git metadata: ${destination}`);
  await requireVacant(destination);
  return destination;
}

async function withWorktreePaths<T>(paths: string[], change: () => Promise<T>) {
  const busy = paths.find((path) => pathsInUse.has(path));
  if (busy) throw new Error(`Another bridge worktree operation is using ${busy}.`);
  for (const path of paths) pathsInUse.add(path);
  try {
    return await change();
  } finally {
    for (const path of paths) pathsInUse.delete(path);
  }
}

function gitName(value: string | undefined, field: string) {
  if (value === undefined) return undefined;
  const name = value.trim();
  if (!name || name.startsWith("-") || /[\x00-\x1f]/.test(name)) throw new Error(`A valid ${field} is required.`);
  return name;
}

async function resolveBase(ctx: AdapterContext, root: string, base?: string) {
  const [primary] = base ? [] : await gitWorktrees(ctx, root);
  const refs = base ? [base] : ["refs/remotes/origin/HEAD", "refs/heads/main", "refs/heads/master", primary?.branch];
  for (const ref of refs) {
    if (!ref) continue;
    const oid = await git(ctx, root, "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`);
    if (oid.ok) return oid.stdout.trim();
  }
  throw new Error(base ? `Base ref "${base}" does not resolve to a commit in ${root}.` : `Could not resolve a default base in ${root}. Pass base_branch.`);
}

const exactWorktree = z.object({
  worktree: z.object({
    id: z.string(), repoId: z.string(), hostId: z.literal("local"), path: z.string(),
    address: z.object({ environment: z.literal("local"), worktree: z.string() }).passthrough(),
  }).passthrough(),
});

async function refreshWorktree(ctx: AdapterContext, repo: Repo, path: string) {
  // The list can omit external worktrees. Show resolves an exact Git worktree ID independently of sidebar visibility.
  await execOrca(ctx, ["worktree", "list", ...localArgs, "--repo", `id:${repo.id}`]);
  let failure: unknown;
  for (const wait of [0, 250, 1000]) {
    if (wait) await delay(wait);
    try {
      const { result } = await execOrca(ctx, ["worktree", "show", ...localArgs, "--worktree", `id:${repo.id}::${path}`]);
      const { worktree } = exactWorktree.parse(result);
      if (worktree.repoId !== repo.id || worktree.id !== `${repo.id}::${worktree.path}` || await realpath(worktree.path) !== path) {
        throw new Error("Orca returned a different worktree.");
      }
      explicitTarget(worktree.address.worktree, "worktree address");
      return worktree;
    } catch (error) {
      if (!(error instanceof OrcaCommandError) || !["selector_not_found", "worktree_not_found"].includes(error.code ?? "")) throw error;
      failure = error;
    }
  }
  throw failure;
}

function response(result: Record<string, unknown>) {
  return { text: JSON.stringify({ ok: true, result }), result };
}

export async function createOrcaWorktree(ctx: AdapterContext, options: CreateOptions): Promise<{ text: string; result: unknown }> {
  const project = explicitTarget(options.project, "project");
  const name = explicitTarget(options.name, "worktree name");
  const branch = gitName(options.branch, "branch name");
  const base = gitName(options.baseBranch, "base_branch ref");
  const { agent, prompt, worktreeRoot } = options;
  const fetchFirst = options.fetchFirst === true;
  const repo = options.repo ?? await resolveRepo(ctx, project);
  const launchArgs = agent ? ["--agent", agent, ...(prompt !== undefined ? orcaTextFlag("--prompt", prompt) : [])] : [];
  if (!worktreeRoot) {
    if (fetchFirst) {
      requireLocal("fetch_first", repo);
      await fetchRepo(ctx, repo);
    }
    return execOrca(ctx, [
      "worktree", "create", "--repo", `id:${repo.id}`, "--name", name,
      ...(branch ? ["--branch", branch] : []), ...(base ? ["--base-branch", base] : []),
      "--no-parent", ...launchArgs,
    ], { timeoutMs: 120000 });
  }

  requireLocal("Custom worktree locations", repo);
  const { root, common } = await localGitRoot(ctx, repo.path);
  const taskName = slug(name);
  const requestedPath = /<name>|\{name\}/.test(worktreeRoot)
    ? worktreeRoot.replace(/<name>|\{name\}/g, taskName)
    : join(worktreeRoot, taskName);
  const path = await destinationPath(absolutePath(requestedPath, "worktreeRoot"), common);
  if (fetchFirst) await fetchRepo(ctx, repo);
  const startPoint = await resolveBase(ctx, root, base ?? repo.worktreeBaseRef ?? undefined);
  return withWorktreePaths([path], async () => {
    await mkdir(dirname(path), { recursive: true });
    await requireVacant(path);
    const add = await git(ctx, root, "worktree", "add", "-b", branch ?? taskName, "--", path, startPoint);
    if (!add.ok) {
      const detail = (await gitWorktrees(ctx, root).catch(() => [])).some((worktree) => worktree.path === path)
        ? `Git registered ${path}. Inspect the checkout before retrying.` : `Could not create ${path}.`;
      throw new Error(`${detail} ${gitError(add)}`);
    }

    const worktree = await refreshWorktree(ctx, repo, path).catch((error: unknown) => {
      throw new Error(`Created ${path} in Git. Orca could not confirm the worktree. ${String(error)}`);
    });
    if (!agent) return response({ worktree });

    const { result: launch } = await execOrca(ctx, [
      "agent", "launch", ...localArgs, "--worktree", worktree.address.worktree, ...launchArgs,
    ], { timeoutMs: 120000 }).catch((error: unknown) => {
      throw new Error(`Created ${path}. Orca could not confirm the agent launch. ${String(error)}`);
    });
    return response({ worktree, launch });
  });
}

const agentList = z.object({
  agents: z.array(z.object({ state: z.string().nullish() })),
  truncated: z.boolean().optional(),
});

async function requireIdleWorktree(ctx: AdapterContext, selector: string) {
  const target = [...localArgs, "--worktree", selector];
  const [terminalsReply, agentsReply] = await Promise.all([
    execOrca(ctx, ["terminal", "list", ...target, "--limit", "10000"]),
    execOrca(ctx, ["agent", "list", ...target]),
  ]);
  const terminals = terminalListSchema.parse(terminalsReply.result);
  if (terminals.truncated || terminals.terminals.length) throw new Error("Close live Orca terminals in the selected worktree before moving it.");
  const agents = agentList.parse(agentsReply.result);
  if (agents.truncated || agents.agents.some((agent) => agent.state !== "done")) {
    throw new Error("Wait for agents in the selected Orca worktree to finish before moving it.");
  }
}

export const worktreeMoveAction: Action = {
  description: "Move one local linked Git worktree to a vacant path and verify its new address in Orca. Orca tabs and metadata use the old path and may need to be reopened or restored.",
  needsApproval: true,
  params: {
    worktree: { type: "string", description: "Exact Orca worktree selector, id:<repo-id>::<absolute-path> or path:<absolute-path>." },
    destination: { type: "string", description: "Full absolute or ~/ path for the new checkout. Its parent must already exist." },
  },
  required: ["worktree", "destination"],
  async run(ctx, args) {
    requireLocal("Worktree move");
    const selector = explicitTarget(args.worktree, "worktree");
    const split = selector.startsWith("id:") ? selector.indexOf("::", 4) : -1;
    const exactPath = selector.startsWith("path:") ? selector.slice(5) : split === -1 ? undefined : selector.slice(split + 2);
    if (!exactPath || !isAbsolute(exactPath)) throw new Error("Use an exact id:<repo-id>::<absolute-path> or path:<absolute-path> worktree selector.");
    const requested = absolutePath(args.destination, "destination");
    const target = await resolveWorktree(ctx, selector);
    if (target.hostId !== "local" || target.environmentArgs[1] !== "local" || !target.repoId || !target.path || !isAbsolute(target.path)
        || target.id !== `${target.repoId}::${target.path}` || (selector.startsWith("id:") && selector !== `id:${target.id}`)) {
      throw new Error("Orca could not verify the selected worktree as a local Git checkout.");
    }
    const source = await realpath(target.path);
    if (await realpath(exactPath) !== source) throw new Error("Orca returned a different worktree.");
    const repo = await resolveRepo(ctx, `id:${target.repoId}`);
    requireLocal("Worktree move", repo);
    const { root, common } = await localGitRoot(ctx, repo.path);
    const worktrees = await gitWorktrees(ctx, root);
    const matches = worktrees.filter((worktree) => worktree.path === source || worktree.path === target.path);
    const [entry] = matches;
    if (!entry || matches.length !== 1) throw new Error("Git could not verify the exact source checkout.");
    if (entry === worktrees[0] || source === root) throw new Error("The primary checkout or registered repo path cannot be moved.");
    if (entry.locked || entry.prunable) throw new Error("The selected Git worktree is locked or prunable.");
    const dest = await destinationPath(requested, common);
    if (atOrInside(source, dest)) throw new Error("The destination cannot be inside the source worktree.");
    await realpath(dirname(dest));
    return withWorktreePaths([source, dest], async () => {
      const sourceGit = await localGitRoot(ctx, source);
      if (sourceGit.common !== common) throw new Error("The source worktree belongs to a different Git repository.");
      await requireIdleWorktree(ctx, target.selector);
      await requireVacant(dest);

      const move = await git(ctx, root, "worktree", "move", "--", source, dest);
      if (!move.ok) throw new Error(`Git did not confirm moving ${source} to ${dest}. ${gitError(move)}`);
      const destGit = await localGitRoot(ctx, dest).catch(() => undefined);
      if (destGit?.gitDirectory !== sourceGit.gitDirectory) {
        const nested = join(dest, basename(source));
        const nestedGit = await localGitRoot(ctx, nested).catch(() => undefined);
        if (nestedGit?.gitDirectory === sourceGit.gitDirectory) {
          throw new Error(`Git moved ${source} to ${nested} after the requested destination became occupied. Inspect that checkout before retrying.`);
        }
        throw new Error(`Git reported success but did not register the selected worktree at ${dest}. Inspect the Git worktree list before retrying.`);
      }
      const worktree = await refreshWorktree(ctx, repo, dest).catch((error: unknown) => {
        throw new Error(`Git moved ${source} to ${dest}. Orca could not confirm the new worktree address. ${String(error)}`);
      });
      return response({ previousPath: source, worktree }).text;
    });
  },
};
