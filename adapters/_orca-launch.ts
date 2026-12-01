import { basename } from "node:path";
import * as z from "zod";
import { stringify } from "yaml";
import { getBridgeConfig, getOrcaProjectConfig, type OrcaProjectConfig } from "../config.js";
import { trackTask } from "../task-recording.js";
import type { TaskLocation } from "../state.js";
import { slug } from "./_lib.js";
import { agentForTerminal, defaultOrcaEnvironment, listOrcaAgents } from "./_orca-live.js";
import {
  execOrca, explicitTarget, resolveRepo, resolveWorktree, verifyTerminal,
  type Repo, type WorktreeTarget,
} from "./_orca-targets.js";
import type { AdapterContext } from "./_types.js";
import { createOrcaWorktree } from "./_orca-worktrees.js";

const installedSchema = z.object({
  agents: z.array(z.object({ id: z.string().min(1), default: z.boolean().optional() })),
});

export async function chooseAgent(
  ctx: AdapterContext, project?: OrcaProjectConfig, requested?: string, target?: WorktreeTarget,
) {
  const configured = project?.defaultAgent ?? getBridgeConfig().defaultAgent;
  const agent = requested?.trim() ? explicitTarget(requested, "agent ID") : configured;
  const command = project?.launchCommand;
  if (command && (!requested?.trim() || agent === configured)) {
    return { agent: agent ?? command.trim().split(/\s+/)[0], command };
  }
  if (agent) return { agent };
  const scope = target ? [...target.environmentArgs, "--worktree", target.selector] : [];
  const { result } = await execOrca(ctx, ["agent", "installed", ...scope]);
  const { agents } = installedSchema.parse(result);
  const defaults = agents.filter((item) => item.default);
  const selected = defaults.length === 1 ? defaults[0] : agents.length === 1 ? agents[0] : undefined;
  if (!selected) throw new Error("Choose an agent or set defaultAgent in YAML. Orca did not report a single default.");
  return { agent: selected.id };
}

const outcomeSchema = z.object({
  kind: z.string(),
  handle: z.string().nullish(),
  sessionId: z.string().nullish(),
});
const receiptSchema = z.object({
  outcome: outcomeSchema.optional(),
  terminal: z.object({ handle: z.string() }).optional(),
  agentTerminalHandle: z.string().nullish(),
  terminalHandle: z.string().nullish(),
  launch: z.object({
    outcome: outcomeSchema.optional(),
  }).nullish(),
});

const creationSchema = z.object({
  worktree: z.object({
    id: z.string().optional(),
    path: z.string().optional(),
    displayName: z.string().nullish(),
    address: z.object({ environment: z.string(), worktree: z.string() }).nullish(),
  }).optional(),
  launch: z.object({ worktreeId: z.string().optional() }).nullish(),
});

function receiptSession(result: unknown, environment?: string, worktreeId?: string): TaskLocation | undefined {
  const receipt = receiptSchema.safeParse(result);
  if (!receipt.success) return;
  const { outcome, launch, terminal, terminalHandle, agentTerminalHandle } = receipt.data;
  const started = outcome ?? launch?.outcome;
  const handle = started?.handle ?? terminal?.handle ?? agentTerminalHandle ?? terminalHandle;
  if (!handle) return;
  if (started?.kind === "structured" || started?.kind === "chat") {
    return { transport: "orca-chat", sessionId: started.sessionId ?? handle, environment, worktreeId };
  }
  return { transport: "orca", terminal: handle, environment, worktreeId };
}

function worktreePath(target: { path?: string; id?: string }): string | undefined {
  if (target.path) return target.path;
  if (target.id?.includes("::")) return target.id.slice(target.id.indexOf("::") + 2);
}

function projectName(repo: Repo) {
  return repo.displayName ?? repo.name ?? basename(repo.path);
}

function forRepo(repo: Repo, selector?: string) {
  return getOrcaProjectConfig(`id:${repo.id}`, repo.id, `path:${repo.path}`, repo.path, repo.displayName ?? repo.name ?? undefined,
    selector, basename(repo.path));
}

async function repoForWorktree(ctx: AdapterContext, target: WorktreeTarget): Promise<Repo> {
  const id = target.repoId ?? (target.id?.includes("::") ? target.id.split("::")[0] : undefined);
  if (id) return resolveRepo(ctx, `id:${id}`, true, target.environmentArgs);
  if (target.path) return resolveRepo(ctx, `path:${target.path}`, true, target.environmentArgs);
  throw new Error("Orca did not report the project for this worktree.");
}

function shellArgument(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

async function launchInWorktree(
  ctx: AdapterContext, target: WorktreeTarget, repo: Repo, name: string, prompt: string, agent: string, command?: string,
) {
  const path = worktreePath(target);
  if (!path) throw new Error("Orca did not report the worktree path.");
  const scope = [...target.environmentArgs, "--worktree", target.selector];
  const reply = command
    ? await execOrca(ctx, ["terminal", "create", ...scope, "--keep-open", "--title", name, "--command", `${command} ${shellArgument(prompt)}`])
    : await execOrca(ctx, ["agent", "launch", ...scope, "--agent", agent, "--prompt", prompt], { timeoutMs: 120000 });
  const session = receiptSession(reply.result, target.environmentArgs[1] ?? defaultOrcaEnvironment(), target.id);
  if (!session) return `${reply.text.trimEnd()}\n\nThe action succeeded. Orca did not report a session identity for the task registry.`;
  return trackTask({ app: "orca", project: projectName(repo), name, worktreePath: path, agent, prompt, session }, reply.text);
}

export async function launchOrcaAgent(
  ctx: AdapterContext, args: { worktree: string; prompt: string; name?: string; agent?: string },
) {
  const target = await resolveWorktree(ctx, explicitTarget(args.worktree, "worktree"));
  const repo = await repoForWorktree(ctx, target);
  const { agent, command } = await chooseAgent(ctx, forRepo(repo), args.agent, target);
  const name = args.name?.trim() || target.displayName || target.branch || slug(args.prompt);
  return launchInWorktree(ctx, target, repo, name, args.prompt, agent, command);
}

export async function startOrcaTask(
  ctx: AdapterContext,
  args: { project: string; prompt: string; name?: string; agent?: string; base_branch?: string; fetch_first?: boolean },
) {
  const project = explicitTarget(args.project, "project");
  const repo = await resolveRepo(ctx, project);
  const prefs = forRepo(repo, project);
  const { agent, command } = await chooseAgent(ctx, prefs, args.agent);
  const name = args.name?.trim() || slug(args.prompt);
  const staged = Boolean(command || prefs?.worktreeRoot);
  const created = await createOrcaWorktree(ctx, {
    project, repo, name, baseBranch: args.base_branch, fetchFirst: args.fetch_first === true,
    worktreeRoot: prefs?.worktreeRoot,
    ...(staged ? {} : { agent, prompt: args.prompt }),
  });
  const parsed = creationSchema.safeParse(created.result);
  const createdReceipt = parsed.success ? parsed.data : undefined;
  const worktree = createdReceipt?.worktree ?? (createdReceipt?.launch?.worktreeId
    ? { id: createdReceipt.launch.worktreeId, path: undefined, address: undefined } : undefined);
  const path = worktree && worktreePath(worktree);
  if (!worktree || !path) {
    return `${created.text.trimEnd()}\n\nOrca created the worktree but did not report its path. Use orca_worktrees to locate it.`;
  }
  if (staged) {
    const selector = worktree.address?.worktree ?? (worktree.id ? `id:${worktree.id}` : `path:${path}`);
    const environment = worktree.address?.environment;
    const target = {
      ...worktree,
      path,
      selector: explicitTarget(selector, "worktree"),
      environmentArgs: environment ? ["--environment", explicitTarget(environment, "environment")] : [],
    };
    try {
      return await launchInWorktree(ctx, target, repo, name, args.prompt, agent, command);
    } catch (error) {
      throw new Error(`Worktree created at ${path}. Agent launch failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }
  const session = receiptSession(created.result, worktree.address?.environment ?? defaultOrcaEnvironment(), worktree.id);
  if (!session) return `${created.text.trimEnd()}\n\nOrca did not report a session identity for the task registry.`;
  return trackTask({ app: "orca", project: projectName(repo), name, worktreePath: path, agent, prompt: args.prompt, session }, created.text);
}

const stageSchema = z.object({ stage: z.string().optional(), stages: z.array(z.string()).optional() });
const submissionSchema = z.object({
  accepted: z.boolean().optional(),
  stage: z.string().optional(),
  stages: z.array(z.string()).optional(),
  prompt: stageSchema.nullish(),
  submission: stageSchema.nullish(),
});

const sendSchema = submissionSchema.extend({ send: submissionSchema.optional() });

export async function sendOrcaFollowUp(
  ctx: AdapterContext,
  args: { worktree: string; terminal: string; text: string; wait_seconds?: number },
) {
  const selector = explicitTarget(args.worktree, "worktree");
  const terminal = explicitTarget(args.terminal, "terminal handle");
  const wait = args.wait_seconds ?? 15;
  if (!Number.isSafeInteger(wait) || wait < 1 || wait > 120) throw new Error("wait_seconds must be an integer from 1 to 120.");
  const target = await resolveWorktree(ctx, selector);
  const pane = await verifyTerminal(ctx, target, terminal);
  const path = pane.worktreePath ?? worktreePath(target);
  if (!path) throw new Error("Orca did not report the terminal's worktree path.");
  const repo = await repoForWorktree(ctx, target);
  const environment = target.environmentArgs[1] ?? defaultOrcaEnvironment();
  const agents = await listOrcaAgents(ctx, environment).catch(() => undefined);
  const agent = agentForTerminal(agents?.agents ?? [], pane);
  const { result } = await execOrca(ctx, [
    "terminal", "send", ...target.environmentArgs, "--terminal", terminal, "--text", args.text, "--enter",
    "--wait-submit", String(wait),
  ], { timeoutMs: (wait + 10) * 1000 });
  const receipt = sendSchema.safeParse(result);
  if (!receipt.success) throw new Error("Orca returned an unrecognized delivery receipt. Check the terminal before resending.");
  const { accepted, stage, stages, prompt, submission } = receipt.data.send ?? receipt.data;
  const observed = [stage, ...(stages ?? []), prompt?.stage, ...(prompt?.stages ?? []),
    submission?.stage, ...(submission?.stages ?? [])];
  const pickedUp = observed.includes("turn_started");
  const delivered = accepted === true || pickedUp || observed.includes("input_accepted");
  const output = stringify({
    accepted: delivered,
    pickedUp,
    status: pickedUp ? "turn started" : delivered ? "input accepted; turn start unconfirmed" : "delivery unconfirmed",
    receipt: result,
  });
  if (!delivered) return output;
  return trackTask({
    app: "orca", project: projectName(repo), name: target.displayName || target.branch || basename(path),
    worktreePath: path, agent: agent?.agent || pane.agentIdentity || "unknown", prompt: args.text,
    session: { transport: "orca", terminal, environment, worktreeId: target.id ?? pane.worktreeId },
  }, output);
}
