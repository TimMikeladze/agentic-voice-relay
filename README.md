# agentic-voice-relay

Run your coding agents by talking to Claude. Agentic Voice Relay is a local MCP server for macOS. Claude Desktop runs it on your Mac, and when you talk to Claude it calls the relay's tools to start agents, send them follow-ups and read back what they did. Agents run in Orca worktrees, or in tmux with Claude Code, Codex or any CLI agent.

## What you can do with it

- Start an agent on a task in any project. Each one gets its own worktree and branch, so you can start several at once.
- Ask what's running. Tasks that are waiting on you, blocked or finished are read out first.
- Check in on one agent and hear its recent output, then tell it what to do next.
- Ask questions about a codebase. `claude_ask` runs Claude Code in plan mode and doesn't edit anything.
- Add your own phrases, like "brief me" or "wrap up", that run a plan across all your projects.

Claude keeps its other tools during the call, so code work and the rest of your day go through one conversation.

## Example

One 25-minute call from a phone, nothing typed:

- "What's overdue?" Claude reads the to-do list, closes what's done and moves the rest.
- "What blocks launching my-app?" `claude_ask` reads the docs and code and lists the blockers.
- "Keep replies short and send all code work through Orca." An agent adds that to the relay's `instructions`. It applies after Claude Desktop restarts.
- "Audit my-app for production, add landing page sections to my-site, and port my-web to Expo with Codex." Three agents start, each on its own worktree and branch.
- "What's running?" Agents waiting on you are read out first.

## Things to say

| Say | What happens |
|---|---|
| "Find why checkout returns 500 in my-app. Don't change code yet." | An agent investigates on a new branch and writes up the cause. |
| "Tell the my-app agent to keep the current colors." | `orca_send` types it into that agent's terminal. |
| "Check in on the audit." | `check_in` reads the agent's state and last 60 lines of output. |
| "Stop the Expo agent." | Closes its terminal after you say yes. |
| "Brief me" | Tasks waiting on you, red CI, PRs to review, across every project. |
| "Build dark mode in my-app" | An agent writes a spec and opens a draft PR, then Claude offers to build independent pieces in parallel. |
| "Wrap up" | One line per finished task with its PR link, then asks which sessions to stop. |

The last three are recipes from [config.example.yaml](config.example.yaml). Copy them into your config. "Brief me" needs `gh` logged in.

## How it works

```mermaid
flowchart LR
  you["You, talking to Claude<br/>(phone or Mac)"] --> claude["Claude Desktop on your Mac"]
  claude -- "MCP tool calls" --> relay["Agentic Voice Relay"]
  relay --> orca["Orca: a worktree and branch per task"]
  relay --> tmux["tmux: Claude Code, Codex, any CLI agent"]
  orca --> agents["Agents working in each project"]
  tmux --> agents
  agents -- "state and recent output" --> relay
  relay -- "tool results" --> claude
  claude -- "spoken reply" --> you
```

The relay only sees tool calls. Claude does the listening and talking, and chooses tools from their descriptions and the relay's instructions. Each task you start is recorded in `~/.agentic-voice-relay/tasks.yaml`, so `tasks` and `check_in` can find it later. Orca and tmux own the sessions themselves.

Stopping an agent, closing a tab and moving a worktree need your yes. Orca tools need an explicit project, worktree or terminal, and Claude asks when it's unclear.

## Setup

You need macOS, Node.js 18 or newer, Claude Desktop, and Orca or tmux. The repo is private for now, so you need GitHub access to it.

```bash
npx github:TimMikeladze/agentic-voice-relay
```

The wizard asks before installing anything missing with Homebrew, writes `~/.agentic-voice-relay/config.yaml`, registers the relay with Claude Desktop (after backing up its config), checks that the relay starts, and offers to restart Claude Desktop. Then say "What's running?".

Run it again to update. Your config edits are kept. [Onboarding](docs/onboarding.md) lists each step.

```bash
npx github:TimMikeladze/agentic-voice-relay --yes          # accept every default and install missing tools
npx github:TimMikeladze/agentic-voice-relay --no-install   # never run installers
npx github:TimMikeladze/agentic-voice-relay check          # start the relay against your config and report errors
```

To have your coding agent do the setup instead:

```bash
npx skills add TimMikeladze/agentic-voice-relay -g
```

Then ask it to "set up Agentic Voice Relay". The same skill edits your config and voice commands later.

## Configure

Edit `~/.agentic-voice-relay/config.yaml`, then quit and reopen Claude Desktop. All settings are optional. Paths can start with `~/` or be relative to the YAML file. Every key, with its default:

```yaml
# Agent Orca starts for a new task: claude, codex, opencode, ...
# Default: the agent Orca reports as its own default.
defaultAgent: claude

# Base folder for plain project names in the Claude Code, Codex and tmux tools.
projectsRoot: ~/workspace

# Maximum characters of tool output returned to Claude.
maxOutput: 20000

# Task registry used by tasks and check_in.
stateFile: ~/.agentic-voice-relay/tasks.yaml

# Folder of compiled adapters to load next to the built-in ones.
adaptersDir: ./adapters

# Executable paths. Without one, the relay searches PATH, Homebrew and your login shell.
binaries:
  orca: /usr/local/bin/orca
  claude: ~/.local/bin/claude

# Per project. Keys are Orca repo names, IDs or paths.
projects:
  my-app:
    defaultAgent: codex
    # Shell command that starts the agent, instead of Orca's launcher. Runs through your login shell
    launchCommand: my-launcher
    # Parent directory for new worktrees. <name> or {name} places the task's slug
    worktreeRoot: ~/workspace/my-app-wt-<name>

# Added to the instructions Claude Desktop receives.
instructions: |
  Keep spoken replies to one sentence.
# append (default) or replace
instructionsMode: append

# Voice commands. Each one becomes a tool Claude calls when you say a trigger.
commands:
  standup:
    description: Summarize every running task.
    triggers: ["standup", "what's everyone doing"]
    # Returned to Claude, which follows it. Use tool + args instead to run an existing tool
    prompt: Call tasks, then check_in on anything waiting on me. One sentence per task.
```

A requested agent takes precedence over the project's agent, the global agent, and Orca's default. The installer adds a `$schema` line pointing at [config.schema.json](config.schema.json), so editors with the YAML language server autocomplete keys and flag type errors.

```bash
npx github:TimMikeladze/agentic-voice-relay check   # validate the config and name any bad field
```

[Configuration](docs/configuration.md) covers launch commands, instructions, voice commands, environment overrides, and the recipes in [config.example.yaml](config.example.yaml).

## Tools

| Adapter | What it runs |
|---|---|
| `orca` | Orca projects, worktrees, agents and terminals |
| `claude` | Claude Code tasks in tmux and read-only questions in print mode |
| `codex` | Codex tasks in tmux and read-only questions in exec mode |
| `term` | Any command-line agent in tmux |

`tasks`, `check_in` and `bridge_adapters` come from the relay itself. [Orca tools](docs/orca-tools.md) lists each Orca tool and its arguments. [Adapter authoring](docs/adapter-authoring.md) shows how to add another app.

## Develop

```bash
bun install
bun run setup   # the same wizard, registering this checkout in place
```

After a code change, run `bun run build` and restart Claude Desktop. The build also regenerates `config.schema.json` from the zod schema in `config.ts`. `bun run test` runs the suite against fake CLIs, temporary Git repositories and an isolated tmux socket. `bun run typecheck` checks types without building. [The implementation plan](docs/PLAN.md) documents the runtime and tool contracts.
