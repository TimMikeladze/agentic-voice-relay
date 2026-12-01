// Shared helpers for adapters (files starting with "_" are not loaded as adapters).
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { getBridgeConfig } from "../config.js";
import { trackTask } from "../task-recording.js";
import type { TmuxSession, TmuxSessionStatus } from "../state.js";
import type { Action, Exec } from "./_types.js";

export const PROJECTS_ROOT = getBridgeConfig().projectsRoot;

// "sample-app" -> ~/workspace/sample-app ; "~/x" and absolute paths pass through.
export function projectDir(project?: string) {
  if (!project) return PROJECTS_ROOT;
  if (project.startsWith("~/")) return join(homedir(), project.slice(2));
  if (isAbsolute(project)) return project;
  const dir = join(PROJECTS_ROOT, project);
  if (!existsSync(dir)) throw new Error(`No project folder ${dir}. Pass a full path, or set AGENT_BRIDGE_PROJECTS_ROOT.`);
  return dir;
}

export const slug = (s: string, n = 40) =>
  String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, n) || "task";

// ---------- tmux ----------
// Every session the bridge starts is named "ab-<tool>-<name>" so it can find them again.
export const PREFIX = "ab-";

const WAITING = /(do you want|allow (this|once|always)|approve|\[y\/n\]|\(y\/n\)|press enter to|waiting for (your )?(input|approval)|❯\s*1\.\s*yes)/i;

export function classify(paneText: string, alive = true): TmuxSessionStatus {
  if (!alive) return "exited";
  // Only the bottom of the screen counts: a prompt that has scrolled up was already answered.
  const tail = paneText.split("\n").filter((l) => l.trim()).slice(-8).join("\n");
  if (WAITING.test(tail)) return "waiting on you";
  return "running";
}

export function lastLine(paneText: string) {
  const lines = paneText.split("\n").map((l) => l.trim()).filter((l) => l && !/^[─━═\-_\s│|>❯]*$/.test(l));
  return (lines.pop() || "").slice(0, 140);
}

const TMUX_IDENTITY = "#{session_created}:#{session_id}";

export async function tmuxSessions(exec: Exec, tool?: string, strict = false): Promise<TmuxSession[]> {
  const r = await exec("tmux", [
    "list-sessions", "-F", `#{session_name}|ab|#{pane_dead}|ab|#{pane_current_path}|ab|${TMUX_IDENTITY}`,
  ]);
  if (!r.ok) {
    if (strict && !/no server running|error connecting to .*\(No such file or directory\)/i.test(r.stderr)) {
      throw new Error(r.stderr.trim() || "tmux session list unavailable");
    }
    return [];
  }
  return r.stdout.trim().split("\n").filter(Boolean).map((line) => {
    const [name, dead, path, created] = line.split("|ab|");
    return { name, alive: dead !== "1", path, created };
  }).filter((session) => session.name.startsWith(PREFIX + (tool ? tool + "-" : "")));
}

export async function capture(exec: Exec, session: string, lines = 40, exact = false) {
  const target = exact ? `=${session}:` : session;
  const r = await exec("tmux", ["capture-pane", "-p", "-J", "-t", target, "-S", `-${lines}`]);
  if (!r.ok) throw new Error(`No tmux session ${session}`);
  return r.stdout;
}

export async function statusLines(exec: Exec, tool?: string) {
  const sessions = await tmuxSessions(exec, tool);
  if (!sessions.length) return `No ${tool ? tool + " " : ""}sessions running.`;
  const out = [];
  for (const s of sessions) {
    const text = await capture(exec, s.name, 40).catch(() => "");
    const project = s.path ? s.path.split("/").pop() : "";
    out.push(`${s.name.slice(PREFIX.length)} (${project}) — ${classify(text, s.alive)} — ${lastLine(text)}`);
  }
  return out.join("\n");
}

// Resolve a short name ("sample-app", "claude-sample-app") to a full session name.
export async function findSession(exec: Exec, tool: string | undefined, name: string) {
  const sessions = await tmuxSessions(exec, tool);
  const want = name.startsWith(PREFIX) ? name : null;
  const hit = sessions.find((s) => s.name === want)
    || sessions.find((s) => s.name === `${PREFIX}${name}`)
    || sessions.find((s) => s.name === `${PREFIX}${tool}-${name}`)
    || sessions.find((s) => s.name.includes(name));
  if (!hit) throw new Error(`No session matching "${name}". Running: ${sessions.map((s) => s.name).join(", ") || "none"}`);
  return hit.name;
}

interface TmuxLaunch {
  tool: string;
  name: string;
  dir: string;
  command: string[];
}

export async function startInTmux(exec: Exec, { tool, name, dir, command }: TmuxLaunch) {
  const session = `${PREFIX}${tool}-${slug(name, 30)}`;
  const exists = await exec("tmux", ["has-session", "-t", `=${session}`]);
  if (exists.ok) throw new Error(`Session ${session} already exists. Use send, or pick another name.`);
  // Multiple args after the options run the command directly (no shell), so prompts can't inject.
  const r = await exec("tmux", ["new-session", "-d", "-P", "-F", TMUX_IDENTITY, "-s", session, "-x", "200", "-y", "50", "-c", dir, ...command]);
  if (!r.ok) throw new Error(`tmux failed: ${r.stderr || r.stdout}`);
  await exec("tmux", ["set-option", "-t", session, "remain-on-exit", "on"]);
  return {
    session,
    created: r.stdout.trim() || undefined,
    text: `Started ${session} in ${dir}. Attach with: tmux attach -t ${session}`,
  };
}

export async function sendText(exec: Exec, session: string, text: string) {
  // -l sends the text literally; a separate Enter submits it.
  const r = await exec("tmux", ["send-keys", "-t", session, "-l", text, ";", "send-keys", "-t", session, "Enter"]);
  if (!r.ok) throw new Error(r.stderr || "send failed");
  return `Sent to ${session}.`;
}

// Standard tmux-backed actions for any interactive terminal agent.
// launch(prompt, binPath) returns the argv that starts the agent with an initial prompt.
// binPath is the agent CLI resolved to an absolute path (tmux doesn't have the login PATH).
interface TerminalAgentOptions {
  tool: string;
  label: string;
  bin: string;
  launch: (prompt: string, binPath: string) => string[];
}

export function terminalAgentActions({ tool, label, bin, launch }: TerminalAgentOptions): Record<string, Action> {
  return {
    status: {
      readOnly: true,
      description: `One line per ${label} session started by the bridge: name, project, running / waiting on you / exited, last line.`,
      run: (ctx) => statusLines(ctx.exec, tool),
    },
    start_task: {
      description: `Start ${label} in a project folder with a task, in a background tmux session. Pass the user's words as the prompt.`,
      params: {
        project: { type: "string", description: "Project folder name under the projects root (e.g. 'sample-app') or a full path." },
        prompt: { type: "string", description: "The task, in the user's words." },
        name: { type: "string", description: "Session name. Default: the project name." },
      },
      required: ["project", "prompt"],
      async run(ctx, a: { project: string; prompt: string; name?: string }) {
        const name = a.name || a.project;
        const worktreePath = projectDir(a.project);
        const started = await startInTmux(ctx.exec, {
          tool, name, dir: worktreePath, command: launch(a.prompt, await ctx.which(bin)),
        });
        return trackTask({
          app: tool, project: a.project, worktreePath, name, agent: bin, prompt: a.prompt,
          session: { transport: "tmux", session: started.session, created: started.created },
        }, started.text);
      },
    },
    peek: {
      readOnly: true,
      description: `Show the last lines of a ${label} session's screen, e.g. to see what it's asking.`,
      params: { session: { type: "string", description: "Session or project name." }, lines: { type: "integer", description: "Default 30." } },
      required: ["session"],
      run: async (ctx, a: { session: string; lines?: number }) => capture(ctx.exec, await findSession(ctx.exec, tool, a.session), a.lines || 30),
    },
    send: {
      description: `Type a message into a running ${label} session and press Enter (follow-ups, or answering its prompt after the user said so).`,
      params: { session: { type: "string" }, text: { type: "string", description: "In the user's words." } },
      required: ["session", "text"],
      run: async (ctx, a: { session: string; text: string }) => sendText(ctx.exec, await findSession(ctx.exec, tool, a.session), a.text),
    },
    stop: {
      needsApproval: true,
      description: `End a ${label} session (kills the tmux session; unsaved agent work in it stops).`,
      params: { session: { type: "string" } },
      required: ["session"],
      run: async (ctx, a: { session: string }) => {
        const s = await findSession(ctx.exec, tool, a.session);
        await ctx.exec("tmux", ["kill-session", "-t", s]);
        return `Stopped ${s}.`;
      },
    },
  };
}
