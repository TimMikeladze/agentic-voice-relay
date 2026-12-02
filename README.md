# agentic-voice-relay

Run coding agents by talking to Claude Desktop. Agentic Voice Relay is a local MCP server for macOS. Claude Desktop transcribes what you say and calls the bridge's tools, and the bridge starts, messages and checks on agents through Orca, Claude Code, Codex or tmux.

| Say | What happens |
|---|---|
| "Build dark mode in my-app" | `orca_start_task` creates a worktree in the `my-app` Orca project and starts an agent with that prompt. |
| "What's running?" | `tasks` lists every task you started by voice with its live state. Waiting, blocked and unread work shows as "waiting on you". |
| "Check in on my-app" | `check_in` returns the task's state and its recent output, 60 lines by default. |
| "Tell the dark mode agent to keep the current colors as the light theme" | `orca_send` submits the message in that agent's terminal and reports whether the agent started on it. |
| "Ask Claude Code how billing works in my-app" | `claude_ask` runs Claude Code in plan mode and returns the answer. It reads and doesn't edit. |
| "Stop the dark mode agent" | `orca_stop_agent` closes the agent's terminal after you say yes. |

## Install

```bash
npx github:TimMikeladze/agentic-voice-relay
```

This runs the setup wizard. It needs Node.js 18 or newer and access to the GitHub repo. The wizard:

- Checks for Claude Desktop, tmux, Orca, Claude Code and Codex, and asks before installing a missing one with Homebrew.
- Creates or updates `~/.agentic-voice-relay/config.yaml`. It asks which agent Orca should start by default and where your projects live.
- Registers the bridge in `claude_desktop_config.json` after saving a timestamped backup.
- Links the `agentic-voice-relay` skill into `~/.claude/skills` when Claude Code is set up.
- Starts the bridge to check it and offers to restart Claude Desktop.

```bash
npx github:TimMikeladze/agentic-voice-relay --yes          # accept every default and install missing tools
npx github:TimMikeladze/agentic-voice-relay --no-install   # never run installers
npx github:TimMikeladze/agentic-voice-relay check          # start the bridge against your config and report errors
```

Run it again to update. A second run keeps your config edits and leaves the Desktop registration alone when nothing changed. Without a terminal (in CI, for example) it asks nothing, installs nothing and doesn't restart Desktop. It also moves an install from before the rename from `agent-bridge` over to `~/.agentic-voice-relay`. [Onboarding](docs/onboarding.md) lists each wizard step and what the migration copies.

From a clone, `bun install` and `bun run setup` run the same wizard but register the checkout in place, so `bun run build` and a Desktop restart pick up code changes.

### Install with a skill

```bash
npx skills add TimMikeladze/agentic-voice-relay -g
```

This installs the `agentic-voice-relay` skill with the [skills CLI](https://skills.sh) for Claude Code, Codex, Cursor and the other agents it supports. Ask your agent to "set up Agentic Voice Relay". It runs setup, asks you which missing tools to install, and fills in the config. The same skill edits voice commands later and troubleshoots missing tools in Claude Desktop.

## Configure

Edit `~/.agentic-voice-relay/config.yaml`, then quit and reopen Claude Desktop. Config is read at startup.

All settings are optional. Paths can start with `~/` or be relative to the YAML file. Every key, with its default:

```yaml
# Agent Orca starts for a new task: claude, codex, opencode, ...
# Default: the agent Orca reports as its own default.
defaultAgent: claude

# Base folder for plain project names in the Claude Code, Codex and tmux tools.
projectsRoot: ~/workspace

# Maximum characters of tool output returned to Claude.
maxOutput: 20000

# Task registry. See "Check in on tasks".
stateFile: ~/.agentic-voice-relay/tasks.yaml

# Folder of compiled adapters to load next to the built-in ones.
adaptersDir: ./adapters

# Executable paths. Without one, the bridge searches PATH, Homebrew and your login shell.
binaries:
  orca: /usr/local/bin/orca
  claude: ~/.local/bin/claude

# Per project. Keys are Orca repo names, IDs or paths.
projects:
  my-app:
    defaultAgent: codex
    # Shell command that starts the agent, instead of Orca's launcher. See "Start agents with your own command"
    launchCommand: my-launcher
    # Parent directory for new worktrees. <name> or {name} places the task's slug
    worktreeRoot: ~/workspace/my-app-wt-<name>

# Added to the instructions Claude Desktop receives. See below.
instructions: |
  Keep spoken replies to one sentence.
# append (default) or replace
instructionsMode: append

# Voice commands. See below.
commands: {}
```

A requested agent takes precedence over the project's agent, the global agent, and Orca's default.

The installer adds a `# yaml-language-server: $schema=...` line pointing at [config.schema.json](config.schema.json). Editors that use the YAML language server (VS Code with the Red Hat YAML extension, Zed) then autocomplete keys and flag type errors.

`AGENTIC_VOICE_RELAY_HOME` moves the whole directory (config, task registry and copied app). To register a config file somewhere else, run setup with `AGENTIC_VOICE_RELAY_CONFIG=/path/to/config.yaml` set. The `AGENTIC_VOICE_RELAY_DEFAULT_AGENT`, `AGENTIC_VOICE_RELAY_PROJECTS_ROOT`, `AGENTIC_VOICE_RELAY_ADAPTERS`, `AGENTIC_VOICE_RELAY_MAX_OUTPUT` and adapter `*_BIN` environment overrides still work.

### Start agents with your own command

`launchCommand` replaces Orca's launcher for a project. Write the command the way you'd type it in a terminal, without the prompt:

```yaml
projects:
  my-app:
    # A function in ~/.zshrc that starts Claude Code on the work account
    launchCommand: claude-work
```

The bridge opens an Orca terminal in the worktree and runs this line in it:

```sh
"${SHELL:-/bin/sh}" -lic 'claude-work "$1"' launchCommand '<prompt>'
```

Your shell starts as a login and interactive shell, the same mode as Orca's own terminals, so functions and aliases from `~/.zshrc` or `~/.bash_profile` resolve. The prompt arrives as one argument, whatever quotes, `$` or newlines it contains. The shell has to be zsh, bash, ksh or sh. fish isn't supported.

Asking for a different agent than the project's uses Orca's launcher instead. [Launch command shell](docs/launch-command-shell.md) explains the line and its limitations.

## Custom instructions and voice commands

The bridge doesn't hear you. Claude Desktop picks tools from the bridge's instructions and tool descriptions, so that's where customization goes.

`instructions` is appended to the bridge's built-in instructions:

```yaml
instructions: |
  Keep spoken replies to one sentence.
  "The dashboard" means the my-app project.
  Ask before starting more than three tasks at once.
# Optional - Drop the built-in text and use only yours
# instructionsMode: replace
```

The built-in text covers tool choice, approval and target rules. With `instructionsMode: replace` you have to restate whatever of that you still want.

`commands` adds tools of your own. The key is the tool name. Claude calls the tool when you say one of its `triggers`.

```yaml
commands:
  # Returns the prompt to Claude, which follows it
  standup:
    description: Summarize every running task.
    triggers: ["standup", "what's everyone doing"]
    prompt: Call tasks, then check_in on anything waiting on me. One sentence per task.

  # Runs an existing tool with preset arguments
  look-into:
    description: Start an agent investigating a problem in a project.
    triggers: ["look into <problem> in <project>"]
    params:
      problem: The problem, in the user's words
      project: Orca project name
      agent: { description: Agent ID, optional: true }
    tool: orca_start_task
    args:
      project: "{project}"
      prompt: Look into {problem}. Find the cause and write up what you found with a proposed fix. Don't change code yet.
      agent: "{agent}"
```

Say "standup" or "look into the slow dashboard in my-app". `{name}` placeholders in `prompt` and `args` are filled from `params`. Every param is a string and required unless `optional: true`. An optional param you don't give is dropped from `args`, so the tool's own default applies.

A command keeps its tool's approval rule, so one built on an approval-gated tool still needs your yes. The server refuses to start on a config error such as an unknown tool or an undeclared placeholder. To see the error:

```bash
npx github:TimMikeladze/agentic-voice-relay check   # or bun run check-config in a clone. Pass a path to check another file
```

[Voice commands](docs/voice-commands.md) has every rule. The `agentic-voice-relay` skill makes these edits for you: ask "add a voice command that…".

### Command recipes

[config.example.yaml](config.example.yaml) has these commands. Copy the ones you want into your config. Each one returns a plan that Claude carries out with the bridge's tools, so you can say it and walk away.

| Say | What Claude does |
|---|---|
| "brief me" | Gives a spoken briefing across your projects, most urgent first: tasks waiting on you, red CI on main, PRs to review, what's still running. |
| "catch me up on my-app" | Summarizes what changed in the last few days, what's in flight and what's blocked, in five sentences or fewer. |
| "build dark mode in my-app" | Starts an agent that writes a spec, opens a draft PR and builds it. When the pieces are large and independent, the agent stops after the spec and Claude asks whether to build them in parallel. Say "with codex" to pick the agent. |
| "wrap up" | Reads one sentence per finished or idle task with its PR link, then asks which sessions to stop. |

"brief me" and "catch me up" need `gh` logged in. `claude_ask` runs Claude Code in plan mode, which can run `gh` and `git` but edits nothing.

## Tools

| Adapter | What it runs |
|---|---|
| `orca` | Orca projects, worktrees, agents, and terminals |
| `claude` | Claude Code tasks in tmux and read-only questions in print mode |
| `codex` | Codex tasks in tmux and read-only questions in exec mode |
| `term` | Any command-line agent in tmux |

Claude picks the tool. `bridge_adapters` lists every adapter and action.

Orca tools need an explicit project, worktree or terminal, and Claude asks when the target is unclear. Stopping an agent, closing a tab and moving a worktree need your yes. A launch reports when the agent started but Orca couldn't confirm the prompt reached it. Check that session before retrying. [Orca tools](docs/orca-tools.md) lists each tool and its arguments.

## Check in on tasks

Ask "What's running?" to call `tasks`, or "Check in on my-app" to call `check_in` with a project, task name or ID. If several sessions match, `check_in` returns the choices and you pick one.

`check_in` also finds an existing Orca session in a named project that the bridge didn't start.

Each start and each accepted follow-up is recorded in `~/.agentic-voice-relay/tasks.yaml`, including the prompt you gave. The bridge removes an entry once it confirms the session is gone. Orca and tmux own the sessions themselves.

## Develop

```bash
bun run typecheck
bun run test
```

`bun run build` regenerates `config.schema.json` from the zod schema in `config.ts`. The suite builds the server, runs `bun test`, and exercises Node, fake CLIs, temporary Git repositories, and an isolated tmux socket. See [adapter authoring](docs/adapter-authoring.md) to add an app. [The implementation plan](docs/PLAN.md) documents the runtime and tool contracts.
