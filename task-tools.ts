import { basename } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { stringify } from "yaml";
import { getBridgeConfig } from "./config.js";
import { capture, classify, lastLine, tmuxSessions } from "./adapters/_lib.js";
import type { AdapterContext } from "./adapters/_types.js";
import {
  agentForTerminal, defaultOrcaEnvironment, environmentArgs, listOrcaAgents, listOrcaTerminals, listOrcaWorktrees,
  orcaSessionId, orcaStatus, readOrcaChat, readOrcaTerminal,
} from "./adapters/_orca-live.js";
import { execOrca, explicitTarget, resolveRepo } from "./adapters/_orca-targets.js";
import { pruneTasks, readTasks } from "./task-registry.js";
import type { TaskEntry, TaskInput, TaskLocation } from "./state.js";

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

function taskKey(session: TaskLocation): string {
  if (session.transport === "tmux") return JSON.stringify([session.transport, session.session, session.created]);
  const handle = session.transport === "orca" ? session.terminal : orcaSessionId(session.sessionId);
  return JSON.stringify([session.transport, session.environment ?? defaultOrcaEnvironment(), handle]);
}

async function orcaInventory(ctx: AdapterContext, environment?: string) {
  const [agents, terminals, worktrees] = await Promise.allSettled([
    listOrcaAgents(ctx, environment),
    listOrcaTerminals(ctx, environment),
    listOrcaWorktrees(ctx, environment),
  ]);
  return {
    agents: agents.status === "fulfilled" ? agents.value : undefined,
    terminals: terminals.status === "fulfilled" ? terminals.value : undefined,
    worktrees: worktrees.status === "fulfilled" ? worktrees.value : undefined,
  };
}

export function cleanOutput(text: string, lines: number): string[] {
  return stripVTControlCharacters(text).replace(/\r\n/g, "\n").split("\n")
    .map((line) => (line.split("\r").filter(Boolean).at(-1) ?? "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").trimEnd())
    .filter((line) => !/^\s*[⠁-⣿]/u.test(line) && !/^\s*(?:[|/\\-]|[◐◓◑◒]|[◴◷◶◵]|[▁▂▃▄▅▆▇█])+\s*$/u.test(line.trim()))
    .join("\n").trim().split("\n").filter((line, index, all) => line !== "" || all.length > 1)
    .slice(-lines);
}

interface TaskStatus {
  state: string;
  status: string;
  title?: string;
  output?: string[];
  gone?: boolean;
}

function taskObserver(ctx: AdapterContext) {
  let tmux: ReturnType<typeof tmuxSessions> | undefined;
  const inventories = new Map<string | undefined, ReturnType<typeof orcaInventory>>();
  const observations = new Map<string, Promise<TaskStatus>>();
  const unreadWorktrees = new Map<string, Promise<boolean>>();

  const inventory = (environment?: string) => {
    if (!inventories.has(environment)) inventories.set(environment, orcaInventory(ctx, environment));
    return inventories.get(environment)!;
  };

  async function isUnread(current: Awaited<ReturnType<typeof orcaInventory>>, id?: string | null, env?: string) {
    if (!id) return false;
    const listed = current.worktrees?.worktrees.find((tree) => tree.id === id);
    if (listed) return listed.isUnread === true;
    if (!id.includes("::")) return false;
    const key = JSON.stringify([id, env]);
    if (!unreadWorktrees.has(key)) {
      unreadWorktrees.set(key, execOrca(ctx, ["worktree", "show", ...environmentArgs(env), "--worktree", `id:${id}`])
        .then(({ result }) => {
          const shown = result as { worktree?: { id?: string; isUnread?: boolean } } | undefined;
          return shown?.worktree?.id === id && shown.worktree.isUnread === true;
        }).catch(() => false));
    }
    return unreadWorktrees.get(key)!;
  }

  async function inspect(task: TaskInput, lines?: number): Promise<TaskStatus> {
    const location = task.session;
    if (location.transport === "tmux") {
      tmux ??= tmuxSessions(ctx.exec, undefined, true);
      const sessions = await tmux.catch(() => undefined);
      if (!sessions) return { state: "unknown", status: "unavailable" };
      const session = sessions.find(({ name, created }) =>
        name === location.session && (!location.created || created === location.created),
      );
      if (!session) return { state: "gone", status: "gone", gone: true };
      const text = await capture(ctx.exec, session.name, lines ?? 20, true).catch(() => undefined);
      if (text === undefined) return { state: "unknown", status: "unavailable" };
      const output = cleanOutput(text, lines ?? 20);
      const state = classify(output.join("\n"), session.alive);
      return { state, status: state, title: lastLine(output.join("\n")), ...(lines ? { output } : {}) };
    }

    const env = location.environment ?? defaultOrcaEnvironment();
    const current = await inventory(env);
    const agents = current.agents?.agents ?? [];
    if (location.transport === "orca-chat") {
      const agent = agents.find(({ orcaSessionId: id }) => id && orcaSessionId(id) === orcaSessionId(location.sessionId));
      if (!agent && current.agents && !current.agents.truncated) return { state: "gone", status: "gone", gone: true };
      const transcript = lines ? await readOrcaChat(ctx, location.sessionId, lines, env) : undefined;
      const state = agent?.state || transcript?.state || "unknown";
      const unread = await isUnread(current, agent?.worktreeId ?? location.worktreeId, env);
      const output = transcript && cleanOutput(transcript.entries.map(({ text, content }) => text ?? content ?? "").join("\n"), lines!);
      return { state, status: orcaStatus(state, unread || agent?.isUnread), title: agent?.title ?? undefined, output };
    }

    const terminal = current.terminals?.terminals.find(({ handle }) => handle === location.terminal);
    if (!terminal && current.terminals && !current.terminals.truncated) return { state: "gone", status: "gone", gone: true };
    const possible = terminal ? [] : agents.filter(({ terminalHandle, worktreeId }) =>
      terminalHandle === location.terminal && (!location.worktreeId || location.worktreeId === worktreeId),
    );
    const agent = terminal ? agentForTerminal(agents, terminal) : possible.length === 1 ? possible[0] : undefined;
    const unread = await isUnread(current, terminal?.worktreeId ?? agent?.worktreeId ?? location.worktreeId, env);
    const tail = lines ? await readOrcaTerminal(ctx, location.terminal, lines, env) : undefined;
    const state = agent?.state || tail?.status || (terminal?.connected ? "running" : "unknown");
    return {
      state, status: orcaStatus(state, unread || agent?.isUnread),
      title: agent?.title ?? terminal?.title ?? undefined,
      output: tail ? cleanOutput(tail.tail.join("\n"), lines!) : undefined,
    };
  }

  return {
    inventory,
    inspect,
    status(task: TaskEntry) {
      const key = taskKey(task.session);
      if (!observations.has(key)) observations.set(key, inspect(task));
      return observations.get(key)!;
    },
  };
}

async function currentTasks(observer: ReturnType<typeof taskObserver>) {
  const file = getBridgeConfig().stateFile;
  const entries = await readTasks(file);
  const withStatus = await Promise.all(entries.map(async (task) => ({ ...task, ...await observer.status(task) })));
  const gone = new Set(withStatus.filter(({ gone }) => gone).map(({ id }) => id));
  await pruneTasks(file, gone);
  return withStatus.filter(({ gone }) => !gone);
}

export async function listVoiceTasks(ctx: AdapterContext): Promise<string> {
  return stringify(await currentTasks(taskObserver(ctx)));
}

function oneSession<T extends TaskInput>(entries: T[], query: string): T | undefined {
  const distinct = new Map(entries.map((task) => [taskKey(task.session), task]));
  if (distinct.size > 1) {
    const choices = [...distinct.values()].map((task) => {
      const id = "id" in task ? ` (${task.id})` : ` (${task.worktreePath})`;
      return `${task.name}${id}`;
    });
    throw new Error(`Multiple sessions match "${query}". Choose ${choices.join(", ")}.`);
  }
  return distinct.values().next().value;
}

async function findInOrca(ctx: AdapterContext, query: string, observer: ReturnType<typeof taskObserver>): Promise<TaskInput> {
  const repo = await resolveRepo(ctx, query);
  const environment = defaultOrcaEnvironment();
  const { agents, terminals, worktrees } = await observer.inventory(environment);
  if (!agents && !terminals) throw new Error("Orca did not return agents or terminals for the project.");
  if (agents?.truncated || terminals?.truncated || worktrees?.truncated) {
    throw new Error("Orca returned incomplete project inventory. Could not identify a unique session.");
  }
  const project = repo.displayName ?? repo.name ?? query;
  const owns = (id?: string | null) => Boolean(id?.startsWith(`${repo.id}::`) ||
    worktrees?.worktrees.some((tree) => tree.id === id && tree.repoId === repo.id));
  const pathFor = (id?: string | null) => worktrees?.worktrees.find((tree) => tree.id === id)?.path
    ?? (id?.includes("::") ? id.slice(id.indexOf("::") + 2) : repo.path);
  const candidates: TaskInput[] = [];
  const unassigned: TaskInput[] = [];
  for (const terminal of terminals?.terminals ?? []) {
    if (!owns(terminal.worktreeId) || terminal.orphaned) continue;
    const agent = agentForTerminal(agents?.agents ?? [], terminal);
    const profile = agent?.agent ?? terminal.agentIdentity;
    const entry: TaskInput = {
      app: "orca", project, name: agent?.title || terminal.title || basename(pathFor(terminal.worktreeId)),
      worktreePath: terminal.worktreePath || pathFor(terminal.worktreeId), agent: profile || "unknown", prompt: "",
      session: { transport: "orca", terminal: terminal.handle, environment, worktreeId: terminal.worktreeId },
    };
    (profile ? candidates : unassigned).push(entry);
  }
  for (const agent of agents?.agents ?? []) {
    if (!owns(agent.worktreeId)) continue;
    const worktreePath = pathFor(agent.worktreeId);
    const worktreeId = agent.worktreeId ?? undefined;
    let session: TaskLocation;
    if ((agent.kind === "chat" || agent.kind === "structured") && agent.orcaSessionId) {
      session = { transport: "orca-chat", sessionId: agent.orcaSessionId, environment, worktreeId };
    } else if (!terminals && agent.terminalHandle) {
      session = { transport: "orca", terminal: agent.terminalHandle, environment, worktreeId };
    } else {
      continue;
    }
    candidates.push({
      app: "orca", project, name: agent.title || basename(worktreePath), worktreePath,
      agent: agent.agent || "unknown", prompt: "", session,
    });
  }
  const task = oneSession(candidates.length ? candidates : unassigned, query);
  if (!task) throw new Error(`No live session found for "${query}".`);
  return task;
}

export async function checkIn(ctx: AdapterContext, target: unknown, requestedLines: unknown = 60): Promise<string> {
  const query = explicitTarget(target, "project, task name, or task ID");
  if (typeof requestedLines !== "number" || !Number.isSafeInteger(requestedLines) || requestedLines < 1) {
    throw new Error("lines must be a positive integer.");
  }
  const observer = taskObserver(ctx);
  const entries = await currentTasks(observer);
  const q = normalize(query);
  const direct = entries.find(({ id }) => normalize(id) === q);
  const matches = entries.filter(({ name, project, worktreePath }) =>
    normalize(name) === q || normalize(project) === q || normalize(basename(project)) === q || normalize(worktreePath) === q,
  );
  const task = direct ?? oneSession(matches, query) ?? await findInOrca(ctx, query, observer);
  const status = await observer.inspect(task, requestedLines);
  if (status.gone) throw new Error(`The session for "${task.name}" is gone.`);
  const { output, ...metadata } = status;
  return stringify({ ...task, ...metadata, output: output ?? [] });
}
