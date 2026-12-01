// Generic terminal adapter: run ANY command-line agent in a background tmux session.
// Use this for agents that have no adapter of their own yet (aider, opencode, gemini, cursor-agent, ...).
// It also shows every session the bridge started, whatever adapter started it.
import { statusLines, capture, findSession, sendText, startInTmux, projectDir } from "./_lib.mjs";

export default {
  name: "term",
  label: "Terminal agents (tmux)",
  bin: "tmux",
  binEnv: "TMUX_BIN",
  actions: {
    status: {
      readOnly: true,
      description: "Every session the bridge started (Claude Code, Codex, others): name, project, running / waiting on you / exited, last line.",
      run: (ctx) => statusLines(ctx.exec),
    },
    start: {
      description:
        "Start any CLI agent in a project folder in a background tmux session, e.g. command ['aider','--message','fix lint']. " +
        "Prefer an app's own adapter when there is one.",
      params: {
        project: { type: "string", description: "Project folder name or full path." },
        command: { type: "array", items: { type: "string" }, description: "Program and its arguments, one item each." },
        name: { type: "string", description: "Session name. Default: project name." },
      },
      required: ["project", "command"],
      run: async (ctx, a) => {
        const [prog, ...rest] = a.command;
        return startInTmux(ctx.exec, { tool: "term", name: a.name || a.project, dir: projectDir(a.project), command: [await ctx.which(prog), ...rest] });
      },
    },
    peek: {
      readOnly: true,
      description: "Show the last lines of any bridge session's screen.",
      params: { session: { type: "string" }, lines: { type: "integer" } },
      required: ["session"],
      run: async (ctx, a) => capture(ctx.exec, await findSession(ctx.exec, undefined, a.session), a.lines || 30),
    },
    send: {
      description: "Type a message into any bridge session and press Enter.",
      params: { session: { type: "string" }, text: { type: "string" } },
      required: ["session", "text"],
      run: async (ctx, a) => sendText(ctx.exec, await findSession(ctx.exec, undefined, a.session), a.text),
    },
  },
};
