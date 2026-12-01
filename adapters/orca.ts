// Orca adapter. Flags come from the installed Orca CLI.
// Run orca_help to inspect the available flags.

import { slug } from "./_lib.js";
import { getBridgeConfig, getOrcaProjectConfig } from "../config.js";
import { launchOrcaAgent, sendOrcaFollowUp, startOrcaTask } from "./_orca-launch.js";
import { listOrcaAgents, listOrcaWorktrees, orcaStatus } from "./_orca-live.js";
import { orcaOperations } from "./_orca-operations.js";
import { createOrcaWorktree, worktreeMoveAction } from "./_orca-worktrees.js";
import { execOrca, explicitTarget, orcaTextFlag, resolveRepo, resolveWorktree, verifyTerminal } from "./_orca-targets.js";
import type { Adapter } from "./_types.js";

const { defaultAgent } = getBridgeConfig();

const parse = (s: string): unknown => JSON.parse(s);
const result = (j: unknown) => (j && typeof j === "object" && "result" in j ? j.result : j);

// Pull the first array we can find (agents / worktrees / items / repos ...).
function rows(j: unknown, keys: string[]): Record<string, unknown>[] {
  const r = result(j);
  if (Array.isArray(r)) return r;
  if (r && typeof r === "object") {
    for (const k of keys) {
      const entries = (r as Record<string, unknown>)[k];
      if (Array.isArray(entries)) return entries;
    }
  }
  return [];
}

const pick = (o: Record<string, unknown>, ...ks: string[]) => ks.map((k) => o?.[k]).find((v) => v !== undefined && v !== null && v !== "");

export default {
  name: "orca",
  label: "Orca",
  bin: "orca",
  binEnv: "ORCA_BIN",
  actions: {
    status: {
      readOnly: true,
      description:
        "Show live Orca state and titles for an explicitly selected project or worktree. Waiting, blocked, and unread worktree states are marked waiting on you.",
      params: {
        project: { type: "string", description: "Explicit registered repo name or ID." },
        worktree: { type: "string", description: "Explicit worktree selector. Supply either project or worktree." },
        include_done: { type: "boolean", description: "Include finished agents. Default false." },
      },
      async run(ctx, args: { project?: string; worktree?: string; include_done?: boolean }) {
        if ((args.project === undefined) === (args.worktree === undefined)) {
          throw new Error("Specify exactly one project or worktree for Orca status.");
        }
        const repo = args.project === undefined ? undefined : await resolveRepo(ctx, explicitTarget(args.project, "project"), true);
        const target = args.worktree === undefined ? undefined : await resolveWorktree(ctx, explicitTarget(args.worktree, "worktree"));
        const environment = target?.environmentArgs[1];
        const { agents } = await listOrcaAgents(ctx, environment, target?.selector);
        const worktrees = repo ? await listOrcaWorktrees(ctx).catch(() => undefined) : undefined;
        const matches = repo ? agents.filter((agent) => agent.worktreeId?.startsWith(`${repo.id}::`) ||
          worktrees?.worktrees.some((tree) => tree.id === agent.worktreeId && tree.repoId === repo.id)) : agents;
        const isDone = (state?: string | null) => /^(done|completed|finished|exited)$/i.test(state ?? "");
        let hidden = 0;
        const lines = [];
        for (const agent of matches) {
          const unread = agent.isUnread || target?.isUnread || worktrees?.worktrees.find(({ id }) => id === agent.worktreeId)?.isUnread;
          if (!args.include_done && isDone(agent.state) && !unread) {
            hidden++;
            continue;
          }
          const where = [agent.repo ?? agent.project, agent.workspace].filter(Boolean).join(" / ");
          const status = orcaStatus(agent.state ?? "unknown", unread);
          lines.push(`${where} — ${status}${agent.title ? ` — ${agent.title.slice(0, 120)}` : ""}`);
        }
        if (target?.isUnread && matches.length === 0) {
          lines.push(`${target.displayName || target.branch || target.selector} — waiting on you`);
        }
        for (const tree of worktrees?.worktrees ?? []) {
          if (tree.repoId === repo?.id && tree.isUnread && !matches.some((agent) => agent.worktreeId === tree.id)) {
            lines.push(`${tree.displayName || tree.branch || tree.id} — waiting on you`);
          }
        }
        const tail = hidden ? `\n(${hidden} finished agent(s) hidden; pass include_done to see them)` : "";
        return (lines.join("\n") || "No active agents.") + tail;
      },
    },

    projects: {
      readOnly: true,
      description: "List the projects (repos) Orca knows about.",
      async run(ctx) {
        const { text: out } = await execOrca(ctx, ["repo", "list"]);
        const list = rows(parse(out), ["repos", "items"]);
        return list.map((r) => `${pick(r, "name", "displayName", "id")}${r.path ? ` — ${r.path}` : ""}`).join("\n") || out;
      },
    },

    worktrees: {
      readOnly: true,
      description: "List worktrees, optionally for one project. Includes ids/selectors you can pass to other tools.",
      params: {
        project: { type: "string", description: "Repo selector/name to filter by." },
        limit: { type: "integer", description: "Max rows. Default 50." },
      },
      async run(ctx, { project, limit = 50 }: { project?: string; limit?: number }) {
        if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("limit must be a positive integer.");
        const repo = project === undefined ? undefined : await resolveRepo(ctx, explicitTarget(project, "project"), true);
        const { text: out } = await execOrca(ctx, [
          "worktree", "list", ...(repo ? ["--repo", `id:${repo.id}`] : []), "--limit", String(limit),
        ]);
        const list = rows(parse(out), ["worktrees", "items"]);
        return list.map((w) => {
          const id = pick(w, "selector", "id", "path");
          return `${pick(w, "repo", "repoName") || ""} / ${pick(w, "name", "branch")} — ${pick(w, "status", "state") || ""} — ${id}`;
        }).join("\n") || out;
      },
    },

    start_task: {
      description: "Create a worktree for the named Orca project and launch a task. Set agent when the user names an agent.",
      params: {
        project: { type: "string", description: "Required registered repo name or exact Orca selector." },
        prompt: { type: "string", description: "The task, in the user's words." },
        name: { type: "string", description: "Worktree and task name. Defaults to a name derived from the prompt." },
        agent: {
          type: "string",
          description: "Optional per-request Orca agent ID. Defaults to project settings, global settings, or Orca's default.",
          default: defaultAgent,
        },
        base_branch: { type: "string", description: "Optional base branch or ref for the new worktree." },
        fetch_first: { type: "boolean", description: "Fetch the local repo before creating the worktree." },
      },
      required: ["project", "prompt"],
      run: startOrcaTask,
    },

    launch_agent: {
      description: "Start an agent with a prompt in an existing explicitly selected Orca worktree.",
      params: {
        worktree: { type: "string", description: "Required exact worktree selector." },
        prompt: { type: "string", description: "The task, in the user's words." },
        name: { type: "string", description: "Optional task name for check-in." },
        agent: { type: "string", description: "Optional per-request agent ID." },
      },
      required: ["worktree", "prompt"],
      run: launchOrcaAgent,
    },

    create_worktree: {
      description: "Create a worktree directly on the specified project and base ref. Use this for a worktree request without an agent.",
      params: {
        project: { type: "string", description: "Required registered repo name or exact id:<id>, name:<name>, or path:<path> selector." },
        branch: { type: "string", description: "Branch name for the new worktree." },
        base_branch: { type: "string", description: "Base branch or ref, for example main or origin/main." },
        fetch_first: { type: "boolean", description: "Fetch the local repo before creating the worktree. Default false." },
      },
      required: ["project", "branch", "base_branch"],
      async run(ctx, args: { project: string; branch: string; base_branch: string; fetch_first?: boolean }) {
        const project = explicitTarget(args.project, "project");
        const branch = args.branch?.trim();
        const base = args.base_branch?.trim();
        if (!branch || branch.startsWith("-")) throw new Error("A branch name is required.");
        if (!base || base.startsWith("-")) throw new Error("A base_branch ref is required.");
        const repo = await resolveRepo(ctx, project);
        const prefs = getOrcaProjectConfig(`id:${repo.id}`, repo.id, `path:${repo.path}`, repo.path,
          repo.displayName ?? repo.name ?? undefined, project);
        const { text } = await createOrcaWorktree(ctx, {
          project, repo, name: slug(branch), branch, baseBranch: base, fetchFirst: args.fetch_first === true,
          worktreeRoot: prefs?.worktreeRoot,
        });
        return text;
      },
    },

    new_terminal: {
      description: "Open a kept-open Orca terminal directly in the specified worktree. Optionally run a command and focus the tab.",
      params: {
        worktree: { type: "string", description: "Required explicit Orca worktree selector, such as id:<repo-id>::<path>." },
        command: { type: "string", description: "Optional shell command to run in the new terminal." },
        title: { type: "string", description: "Optional title of the new terminal tab." },
        focus: { type: "boolean", description: "Focus the new tab. Default false." },
      },
      required: ["worktree"],
      async run(ctx, args: { worktree: string; command?: string; title?: string; focus?: boolean }) {
        const worktree = explicitTarget(args.worktree, "worktree");
        const target = await resolveWorktree(ctx, worktree);
        const { text } = await execOrca(ctx, [
          "terminal", "create", ...target.environmentArgs, "--worktree", target.selector, "--keep-open",
          ...(args.command ? orcaTextFlag("--command", args.command) : []),
          ...(args.title ? orcaTextFlag("--title", args.title) : []),
          ...(args.focus === true ? ["--focus"] : []),
        ]);
        return text;
      },
    },

    read_terminal: {
      readOnly: true,
      description: "Read the last N lines from a terminal handle in the specified Orca worktree.",
      params: {
        worktree: { type: "string", description: "Required explicit Orca worktree selector for the terminal's owner." },
        terminal: { type: "string", description: "Required runtime-issued terminal handle from orca_new_terminal or orca_terminals." },
        lines: { type: "integer", description: "Positive number of lines to read." },
      },
      required: ["worktree", "terminal", "lines"],
      async run(ctx, args: { worktree: string; terminal: string; lines: number }) {
        const worktree = explicitTarget(args.worktree, "worktree");
        const terminal = explicitTarget(args.terminal, "terminal handle");
        if (!Number.isSafeInteger(args.lines) || args.lines < 1) throw new Error("lines must be a positive integer.");
        const target = await resolveWorktree(ctx, worktree);
        await verifyTerminal(ctx, target, terminal);
        const { text } = await execOrca(ctx, [
          "terminal", "read", ...target.environmentArgs, "--terminal", terminal, "--limit", String(args.lines),
        ]);
        return text;
      },
    },

    terminals: {
      readOnly: true,
      description: "List terminals (agent sessions) in a worktree, to get a terminal id for orca_send.",
      params: { worktree: { type: "string", description: "Worktree selector, e.g. from orca_worktrees." } },
      required: ["worktree"],
      async run(ctx, { worktree }: { worktree: string }) {
        const target = await resolveWorktree(ctx, explicitTarget(worktree, "worktree"));
        return (await execOrca(ctx, ["terminal", "list", ...target.environmentArgs, "--worktree", target.selector])).text;
      },
    },

    send: {
      description: "Submit a follow-up to a verified Orca terminal and wait for evidence the agent started its turn.",
      params: {
        worktree: { type: "string", description: "Required explicit selector for the terminal's worktree." },
        terminal: { type: "string", description: "Runtime-issued terminal handle from orca_terminals." },
        text: { type: "string", description: "Follow-up in the user's words." },
        wait_seconds: { type: "integer", description: "Seconds to observe the submitted message. Defaults to 15." },
      },
      required: ["terminal", "text", "worktree"],
      run: sendOrcaFollowUp,
    },

    ...orcaOperations,
    worktree_move: worktreeMoveAction,

    help: {
      readOnly: true,
      description: "Show `orca --help`, or help for one subcommand (e.g. 'worktree'). Use when a flag seems wrong.",
      params: { subcommand: { type: "string", description: "Optional subcommand." } },
      args: ({ subcommand }: { subcommand?: string }) => [...(subcommand ? subcommand.split(/\s+/) : []), "--help"],
    },
  },
} satisfies Adapter;
