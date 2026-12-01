import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import * as z from "zod";
import type { AdapterContext, CommandOptions } from "./_types.js";

const replySchema = z.object({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.object({
    message: z.string(),
    code: z.string().optional(),
    data: z.object({ nextSteps: z.array(z.string()).optional() }).nullish(),
  }).nullish(),
});

export class OrcaCommandError extends Error {
  constructor(message: string, readonly code?: string, readonly result?: unknown) {
    super(message);
    this.name = "OrcaCommandError";
  }
}

export async function execOrca(ctx: AdapterContext, args: string[], options?: CommandOptions) {
  // Orca recognizes local as an explicit flag even on builds that treat the environment variable as a saved name.
  const local = process.env.ORCA_ENVIRONMENT?.trim() === "local" && !args.includes("--environment")
    ? ["--environment", "local"] : [];
  const response = await ctx.exec("orca", [...args, ...local, "--json"], options);
  let payload: unknown;
  try {
    payload = JSON.parse(response.stdout);
  } catch {
    // Orca can report process-level errors without a JSON response.
  }
  const reply = replySchema.safeParse(payload);
  const command = `orca ${args.slice(0, 2).join(" ")}`;
  if (!response.ok || (reply.success && !reply.data.ok)) {
    const error = reply.success ? reply.data.error : undefined;
    const detail = error?.data?.nextSteps?.[0] || error?.message
      || response.stderr.trim() || response.stdout.trim() || `exit ${response.code}`;
    const result = response.code === 1 && !response.timedOut && reply.success && reply.data.ok ? reply.data.result : undefined;
    throw new OrcaCommandError(`${command} failed: ${detail}`, error?.code, result);
  }
  if (!reply.success) throw new Error(`${command} returned invalid JSON`);
  return { text: response.stdout, result: reply.data.result };
}

export function orcaTextFlag(flag: string, value: string): string[] {
  return value.startsWith("--") ? [`${flag}=${value}`] : [flag, value];
}

export function explicitTarget(value: unknown, field: string): string {
  const target = typeof value === "string" ? value.trim() : "";
  if (!target || target.startsWith("-") || /^(active|current)$/i.test(target)) {
    throw new Error(`An explicit ${field} is required. Choose a named target or exact ID.`);
  }
  return target;
}

const repoSchema = z.object({
  id: z.string().min(1),
  path: z.string().min(1),
  displayName: z.string().nullish(),
  name: z.string().nullish(),
  kind: z.string().optional(),
  worktreeBaseRef: z.string().nullish(),
  hostId: z.string().nullish(),
  executionHostId: z.string().nullish(),
  connectionId: z.string().nullish(),
});
const repoListSchema = z.object({ repos: z.array(repoSchema) });
export type Repo = z.infer<typeof repoSchema>;

export function remoteRepoHost(repo: Repo): string | undefined {
  const host = repo.executionHostId?.trim() || repo.hostId?.trim();
  if (host && host !== "local") return host;
  const connection = repo.connectionId?.trim();
  return connection ? `ssh:${encodeURIComponent(connection)}` : undefined;
}

export async function resolveRepo(
  ctx: AdapterContext, project: string, allowFolder = false, environmentArgs: string[] = [],
): Promise<Repo> {
  const { result } = await execOrca(ctx, ["repo", "list", ...environmentArgs]);
  const { repos } = repoListSchema.parse(result);
  const matches = repos.filter((repo) => {
    if (project.startsWith("id:")) return project.slice(3) === repo.id;
    if (project.startsWith("path:")) return project.slice(5) === repo.path;
    const name = (repo.displayName ?? repo.name)?.toLowerCase();
    if (project.startsWith("name:")) return project.slice(5).toLowerCase() === name;
    return project === repo.id || project === repo.path || project.toLowerCase() === name;
  });
  if (matches.length > 1) {
    throw new Error(`Ambiguous project "${project}". Use one of ${matches.map(({ id, path }) => `id:${id} (${path})`).join(", ")}.`);
  }
  const [repo] = matches;
  if (!repo) throw new Error(`Project "${project}" not found in Orca.`);
  if (!allowFolder && repo.kind && repo.kind !== "git") throw new Error(`Project "${project}" is not a Git repository.`);
  return repo;
}

export async function fetchRepo(ctx: AdapterContext, repo: Repo) {
  const environment = process.env.ORCA_ENVIRONMENT?.trim();
  if ((environment && environment !== "local") || process.env.ORCA_PAIRING_CODE?.trim() || !isAbsolute(repo.path)) {
    throw new Error("fetch_first requires a local Git repository.");
  }
  const directory = await realpath(repo.path);
  const env = { GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_COMMON_DIR: undefined, GIT_NAMESPACE: undefined };
  const root = await ctx.exec("git", ["-C", directory, "rev-parse", "--show-toplevel"], { env });
  if (!root.ok || !isAbsolute(root.stdout.trim()) || await realpath(root.stdout.trim()) !== directory) {
    throw new Error(`Git fetch refused: ${repo.path} is not the repository root.`);
  }
  const fetch = await ctx.exec("git", ["-C", directory, "fetch"], { env, timeoutMs: 120000 });
  if (!fetch.ok) throw new Error(`Git fetch failed in ${repo.path}: ${fetch.stderr.trim() || fetch.stdout.trim()}`);
}

const worktreeSchema = z.object({
  worktree: z.object({
    id: z.string().optional(),
    path: z.string().optional(),
    repoId: z.string().optional(),
    hostId: z.string().nullish(),
    displayName: z.string().nullish(),
    branch: z.string().nullish(),
    isUnread: z.boolean().optional(),
    address: z.object({ environment: z.string(), worktree: z.string() }).nullish(),
  }),
});

export interface WorktreeTarget {
  environmentArgs: string[];
  selector: string;
  id?: string;
  path?: string;
  repoId?: string;
  hostId?: string | null;
  displayName?: string | null;
  branch?: string | null;
  isUnread?: boolean;
}

export async function resolveWorktree(ctx: AdapterContext, selector: string): Promise<WorktreeTarget> {
  const { result } = await execOrca(ctx, ["worktree", "show", "--worktree", selector]);
  const { worktree: { address, ...worktree } } = worktreeSchema.parse(result);
  const { id } = worktree;
  if (address) {
    return {
      ...worktree,
      environmentArgs: ["--environment", explicitTarget(address.environment, "environment")],
      selector: explicitTarget(address.worktree, "worktree address"),
    };
  }
  if (address === undefined && id?.includes("::")) return { ...worktree, environmentArgs: [], selector: `id:${id}` };
  throw new Error(`Worktree "${selector}" has no verified address.`);
}

export const terminalSchema = z.object({
  handle: z.string(),
  worktreeId: z.string().optional(),
  worktreePath: z.string().optional(),
  title: z.string().nullish(),
  tabId: z.string().nullish(),
  leafId: z.string().nullish(),
  agentIdentity: z.string().nullish(),
  connected: z.boolean().optional(),
  writable: z.boolean().optional(),
  orphaned: z.boolean().optional(),
});

export const terminalListSchema = z.object({
  terminals: z.array(terminalSchema),
  truncated: z.boolean().optional(),
});

export async function verifyTerminal(ctx: AdapterContext, target: WorktreeTarget, handle: string) {
  const { result } = await execOrca(ctx, [
    "terminal", "list", ...target.environmentArgs, "--worktree", target.selector, "--limit", "10000",
  ]);
  const { terminals, truncated } = terminalListSchema.parse(result);
  if (truncated) throw new Error("Orca returned a truncated terminal list. Could not verify a unique terminal handle.");
  const matches = terminals.filter((terminal) => terminal.handle === handle);
  if (matches.length > 1) throw new Error(`Ambiguous terminal "${handle}" in the selected worktree.`);
  const [terminal] = matches;
  if (!terminal) throw new Error(`Terminal "${handle}" not found in worktree "${target.selector}".`);
  if (target.id && terminal.worktreeId && terminal.worktreeId !== target.id) {
    throw new Error(`Terminal "${handle}" belongs to a different worktree than "${target.selector}".`);
  }
  return terminal;
}
