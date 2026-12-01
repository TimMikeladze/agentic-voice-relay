// Claude Code adapter.
// Long tasks run interactively in tmux (claude_start_task / status / peek / send / stop).
// Quick questions use headless print mode (claude_ask).
import { terminalAgentActions, projectDir } from "./_lib.js";

import type { Adapter } from "./_types.js";

export default {
  name: "claude",
  label: "Claude Code",
  bin: "claude",
  binEnv: "CLAUDE_BIN",
  actions: {
    ...terminalAgentActions({
      tool: "claude",
      label: "Claude Code",
      bin: "claude",
      launch: (prompt, bin) => [bin, prompt], // `claude "<prompt>"` starts an interactive session with that first message
    }),
    ask: {
      readOnly: true,
      description:
        "Ask Claude Code a quick question about a project and get the answer back (headless, plan mode: reads, doesn't edit). " +
        "For real work use claude_start_task.",
      params: {
        project: { type: "string", description: "Project folder name or full path." },
        prompt: { type: "string" },
      },
      required: ["project", "prompt"],
      args: ({ prompt }: { prompt: string }) => ["-p", prompt, "--output-format", "json", "--permission-mode", "plan"],
      cwd: ({ project }: { project: string }) => projectDir(project),
      timeoutMs: 170000,
      format: (out) => {
        const j = JSON.parse(out) as { result?: string; text?: string };
        return j.result ?? j.text ?? out;
      },
    },
  },
} satisfies Adapter;
