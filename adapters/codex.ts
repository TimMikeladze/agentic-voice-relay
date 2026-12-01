// OpenAI Codex CLI adapter.
// Long tasks run interactively in tmux (codex_start_task / status / peek / send / stop).
// Quick questions use `codex exec` in a read-only sandbox (codex_ask).
import { terminalAgentActions, projectDir } from "./_lib.js";

import type { Adapter } from "./_types.js";

export default {
  name: "codex",
  label: "Codex",
  bin: "codex",
  binEnv: "CODEX_BIN",
  actions: {
    ...terminalAgentActions({
      tool: "codex",
      label: "Codex",
      bin: "codex",
      launch: (prompt, bin) => [bin, prompt], // `codex "<prompt>"` opens the TUI with that first message
    }),
    ask: {
      readOnly: true,
      description:
        "Ask Codex a quick question about a project and get the answer back (non-interactive, read-only sandbox). " +
        "For real work use codex_start_task.",
      params: {
        project: { type: "string", description: "Project folder name or full path." },
        prompt: { type: "string" },
      },
      required: ["project", "prompt"],
      args: ({ prompt }: { prompt: string }) => ["exec", "--sandbox", "read-only", "--skip-git-repo-check", prompt],
      cwd: ({ project }: { project: string }) => projectDir(project),
      timeoutMs: 170000,
      // codex exec streams progress on stderr and prints the final message on stdout.
      format: (out) => out.trim().split("\n").slice(-40).join("\n"),
    },
  },
} satisfies Adapter;
