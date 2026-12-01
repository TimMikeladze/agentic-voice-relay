# agent-bridge

A small local MCP server that lets Claude drive coding agents on your Mac through **CLIs** instead of screenshots and clicks. It's generic: each app is one adapter file in `adapters/`.

| Adapter | Covers | How it works |
|---|---|---|
| `orca` | Orca | Orca's own CLI (`orca agent list`, `orca worktree create`, `orca terminal send` and so on) |
| `claude` | Claude Code | Long tasks run interactively in tmux. Quick questions use `claude -p` in plan mode |
| `codex` | Codex CLI | Long tasks run interactively in tmux. Quick questions use `codex exec --sandbox read-only` |
| `term` | Any other terminal agent (aider, opencode, gemini, cursor-agent…) | Runs any command in tmux. Its status view shows every bridge session |

The order of preference is the app's own CLI, then tmux, then computer use (only for apps with neither).

## Install (one time)

```bash
brew install tmux                       # needed for the claude, codex and term adapters
mkdir -p ~/workspace && unzip agent-bridge.zip -d ~/workspace
cd ~/workspace/agent-bridge
node test.mjs                           # offline self-test
bash install.sh                         # registers with the Claude desktop app, then runs a live read-only check
```

Quit and reopen the Claude desktop app. Project names resolve to folders under `~/workspace`. Set `AGENT_BRIDGE_PROJECTS_ROOT` to change that.

## Happy paths (what you say → what runs)

| You say | Tool call | Result |
|---|---|---|
| "What's running?" | `orca_status` + `term_status` | One line each: project, running / waiting on you / done, current task |
| "Chattable: run the tests" | `orca_start_task {project: chattable, prompt: "run the tests"}` | New worktree with an agent working on it |
| "In reportable, have Claude fix lint" | `claude_start_task {project: reportable, prompt: "fix lint"}` | Claude Code starts in tmux session `ab-claude-reportable` |
| "Codex: add a dark mode toggle to peachy" | `codex_start_task …` | Codex starts in tmux |
| "Anything need me?" | `term_status` | Shows e.g. `claude-reportable — waiting on you — Do you want to proceed?` |
| "What's it asking?" | `claude_peek {session: reportable}` | The last screen lines, summarized aloud |
| "Yes, go ahead" | `claude_send {session: reportable, text: "1"}` | Answers the agent's prompt |
| "Tell benchable to also update the README" | `orca_send` or `claude_send` | Follow-up sent to the running agent |
| "Quick: what does chattable's auth middleware do?" | `claude_ask` / `codex_ask` | A read-only answer, spoken back |
| "Stop the codex lint session" | `codex_stop` → asks you → `confirmed: true` | Session ended |
| "Run aider on frosty to fix the build" | `term_start {project: frosty, command: ["aider","--message","fix the build"]}` | Any CLI agent, no adapter needed |

You can watch or take over any tmux session yourself with `tmux attach -t ab-claude-reportable`.

## Adding another app

Use the **agent-bridge-adapter** skill ("add an agent-bridge adapter for X"), or copy `adapters/_template.mjs`. Each action is either:
- `args(a)` → one argv for the app's CLI (plus optional `cwd`, `format`), or
- `run(ctx, a)` → several steps using `ctx.exec(bin, argv)` and `ctx.which(bin)`.

Interactive terminal agents need only a `launch` line, via `terminalAgentActions()` in `adapters/_lib.mjs`.

## Safety

- Commands run with `execFile` and no shell, and tmux starts agents with their arguments passed directly, so a prompt can't inject commands. This is tested.
- Only the actions defined in an adapter can run.
- `needsApproval` actions (stop, and anything that merges, pushes, deploys or deletes) refuse to run without `confirmed: true`.
- Output is capped at 20k characters.

## Tests

`node test.mjs` covers the protocol and the Orca adapter. `node test/agents.test.mjs` covers the tmux, Claude and Codex adapters with a fake agent, including prompt injection and approval gating.
