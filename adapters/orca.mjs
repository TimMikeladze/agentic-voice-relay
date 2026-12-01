// Orca adapter. Every action maps to one `orca` CLI call.
// Flags come from `orca --help`; run orca_help if anything here drifts.

const parse = (s) => JSON.parse(s);
const result = (j) => (j && typeof j === "object" && "result" in j ? j.result : j);

// Pull the first array we can find (agents / worktrees / items / repos ...).
function rows(j, keys) {
  const r = result(j);
  if (Array.isArray(r)) return r;
  for (const k of keys) if (r && Array.isArray(r[k])) return r[k];
  return [];
}

const pick = (o, ...ks) => ks.map((k) => o?.[k]).find((v) => v !== undefined && v !== null && v !== "");

export default {
  name: "orca",
  label: "Orca",
  bin: "orca",
  binEnv: "ORCA_BIN",
  actions: {
    status: {
      readOnly: true,
      description:
        "One line per agent: project, worktree, state (working/idle/done/waiting) and what it's on. " +
        "Use for 'what's running?' / 'anything need me?'. Optional filter by project.",
      params: {
        project: { type: "string", description: "Only this project/repo (case-insensitive substring)." },
        include_done: { type: "boolean", description: "Include finished agents too. Default false." },
      },
      args: () => ["agent", "list", "--json"],
      format(out, { project, include_done }) {
        let list = rows(parse(out), ["agents", "items"]);
        if (project) list = list.filter((a) => String(pick(a, "repo", "project") || "").toLowerCase().includes(project.toLowerCase()));
        const isDone = (a) => /^(done|completed|finished|exited)$/i.test(String(a.state || a.status || ""));
        const shown = include_done ? list : list.filter((a) => !isDone(a));
        const lines = shown.map((a) => {
          const where = [pick(a, "repo", "project"), pick(a, "workspace", "worktree", "branch")].filter(Boolean).join(" / ");
          const what = pick(a, "title", "task", "prompt", "summary") || "";
          return `${where} — ${pick(a, "state", "status") || "unknown"}${what ? ` — ${String(what).slice(0, 120)}` : ""}`;
        });
        const doneCount = list.filter(isDone).length;
        const tail = include_done ? "" : doneCount ? `\n(${doneCount} finished agent(s) hidden; pass include_done to see them)` : "";
        return (lines.join("\n") || "No active agents.") + tail;
      },
    },

    projects: {
      readOnly: true,
      description: "List the projects (repos) Orca knows about.",
      args: () => ["repo", "list", "--json"],
      format(out) {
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
      args: ({ project, limit }) => ["worktree", "list", ...(project ? ["--repo", project] : []), "--limit", limit || 50, "--json"],
      format(out) {
        const list = rows(parse(out), ["worktrees", "items"]);
        return list.map((w) => {
          const id = pick(w, "selector", "id", "path");
          return `${pick(w, "repo", "repoName") || ""} / ${pick(w, "name", "branch")} — ${pick(w, "status", "state") || ""} — ${id}`;
        }).join("\n") || out;
      },
    },

    start_task: {
      description:
        "Start a new task: creates a worktree in a project and launches an agent on it with the prompt. " +
        "Pass the user's words as the prompt, unchanged.",
      params: {
        project: { type: "string", description: "Repo selector/name, as shown by orca_projects." },
        prompt: { type: "string", description: "The task, in the user's words." },
        name: { type: "string", description: "Worktree name. Default: derived from the prompt." },
        agent: { type: "string", description: "Agent id (e.g. claude, codex). Default: Orca's default." },
      },
      required: ["project", "prompt"],
      args: ({ project, prompt, name, agent }) => [
        "worktree", "create",
        "--repo", project,
        "--name", name || prompt.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "task",
        ...(agent ? ["--agent", agent] : []),
        "--prompt", prompt,
        "--json",
      ],
      timeoutMs: 120000,
    },

    terminals: {
      readOnly: true,
      description: "List terminals (agent sessions) in a worktree, to get a terminal id for orca_send.",
      params: { worktree: { type: "string", description: "Worktree selector, e.g. from orca_worktrees." } },
      required: ["worktree"],
      args: ({ worktree }) => ["terminal", "list", "--worktree", worktree, "--json"],
    },

    send: {
      description: "Send a message to an agent already running in a terminal (presses Enter after it).",
      params: {
        terminal: { type: "string", description: "Terminal id from orca_terminals." },
        text: { type: "string", description: "What to send, in the user's words." },
      },
      required: ["terminal", "text"],
      args: ({ terminal, text }) => ["terminal", "send", "--terminal", terminal, "--text", text, "--enter"],
    },

    help: {
      readOnly: true,
      description: "Show `orca --help`, or help for one subcommand (e.g. 'worktree'). Use when a flag seems wrong.",
      params: { subcommand: { type: "string", description: "Optional subcommand." } },
      args: ({ subcommand }) => [...(subcommand ? subcommand.split(/\s+/) : []), "--help"],
    },
  },
};
