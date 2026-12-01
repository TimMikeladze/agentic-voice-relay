import * as z from "zod";
import type { AdapterContext } from "./_types.js";
import { execOrca, terminalListSchema, terminalSchema } from "./_orca-targets.js";

const agentSchema = z.object({
  kind: z.string().optional(),
  agent: z.string().nullish(),
  state: z.string().nullish(),
  title: z.string().nullish(),
  repo: z.string().nullish(),
  project: z.string().nullish(),
  workspace: z.string().nullish(),
  worktreeId: z.string().nullish(),
  terminalHandle: z.string().nullish(),
  paneKey: z.string().nullish(),
  orcaSessionId: z.string().nullish(),
  isUnread: z.boolean().optional(),
});

const worktreeSchema = z.object({
  id: z.string(),
  repoId: z.string().optional(),
  path: z.string().optional(),
  displayName: z.string().nullish(),
  branch: z.string().nullish(),
  isUnread: z.boolean().optional(),
});

const agentListSchema = z.object({ agents: z.array(agentSchema), truncated: z.boolean().optional() });
const worktreeListSchema = z.object({ worktrees: z.array(worktreeSchema), truncated: z.boolean().optional() });

export type OrcaAgent = z.infer<typeof agentSchema>;
export type OrcaTerminal = z.infer<typeof terminalSchema>;

export function environmentArgs(environment?: string): string[] {
  return environment ? ["--environment", environment] : [];
}

export function defaultOrcaEnvironment(): string | undefined {
  return process.env.ORCA_ENVIRONMENT?.trim() || (process.env.ORCA_PAIRING_CODE?.trim() ? undefined : "local");
}

export async function listOrcaAgents(ctx: AdapterContext, environment?: string, worktree?: string) {
  const scope = worktree ? ["--worktree", worktree] : [];
  const { result } = await execOrca(ctx, ["agent", "list", ...environmentArgs(environment), ...scope]);
  return agentListSchema.parse(result);
}

export async function listOrcaWorktrees(ctx: AdapterContext, environment?: string) {
  const { result } = await execOrca(ctx, ["worktree", "list", ...environmentArgs(environment), "--limit", "10000"]);
  return worktreeListSchema.parse(result);
}

export async function listOrcaTerminals(ctx: AdapterContext, environment?: string) {
  const { result } = await execOrca(ctx, ["terminal", "list", ...environmentArgs(environment), "--limit", "10000"]);
  return terminalListSchema.parse(result);
}

export function agentForTerminal(agents: OrcaAgent[], terminal: OrcaTerminal): OrcaAgent | undefined {
  const paneKey = terminal.tabId && terminal.leafId ? `${terminal.tabId}:${terminal.leafId}` : undefined;
  const matches = agents.filter((agent) => agent.terminalHandle === terminal.handle ||
    (paneKey && terminal.worktreeId && agent.worktreeId === terminal.worktreeId && agent.paneKey === paneKey));
  return matches.length === 1 ? matches[0] : undefined;
}

export function orcaSessionId(id: string): string {
  return id.replace(/^orca_session_id:/, "");
}

export function orcaStatus(state: string, unread = false): string {
  return unread || /^(waiting|blocked|waiting on you|needs input)$/i.test(state) ? "waiting on you" : state;
}

const terminalReadSchema = z.object({
  terminal: z.object({ handle: z.string(), status: z.string().optional(), tail: z.array(z.string()) }),
});

export async function readOrcaTerminal(ctx: AdapterContext, terminal: string, lines: number, environment?: string) {
  const { result } = await execOrca(ctx, [
    "terminal", "read", ...environmentArgs(environment), "--terminal", terminal, "--limit", String(lines),
  ]);
  const output = terminalReadSchema.parse(result).terminal;
  if (output.handle !== terminal) throw new Error("Orca returned output for a different terminal.");
  return output;
}

const transcriptSchema = z.object({
  state: z.string().optional(),
  entries: z.array(z.object({
    text: z.string().nullish(),
    content: z.string().nullish(),
    role: z.string().optional(),
  })),
});

export async function readOrcaChat(ctx: AdapterContext, session: string, lines: number, environment?: string) {
  const { result } = await execOrca(ctx, [
    "agent", "read", ...environmentArgs(environment), `orca_session_id:${orcaSessionId(session)}`,
    "--limit", String(Math.min(lines, 100)),
  ]);
  return transcriptSchema.parse(result);
}
