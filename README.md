# agentic-voice-relay

Agentic Voice Relay is a local MCP server for working with coding agents through Claude Desktop. It uses the app's CLI when available and tmux for other terminal agents.

| Adapter | What it runs |
|---|---|
| `orca` | Orca projects, worktrees, agents, and terminals |
| `claude` | Claude Code tasks in tmux and read-only questions in print mode |
| `codex` | Codex tasks in tmux and read-only questions in exec mode |
| `term` | Any command-line agent in tmux |

## Install

```bash
npx github:TimMikeladze/agentic-voice-relay
```

This runs the setup wizard. It needs Node.js 18 or newer and access to the GitHub repo. The wizard:

- Checks for Claude Desktop, tmux, Orca, Claude Code and Codex, and offers to install each missing one with Homebrew. It shows the command and asks before running it. Orca has no installer here, since Homebrew's `orca` cask is an unrelated tool.
- Copies the bridge to `~/.agentic-voice-relay/app` so Claude Desktop never runs it from the npx cache.
- Creates or updates `~/.agentic-voice-relay/config.yaml`. It asks which agent Orca should start by default and where your projects live, and offers a starter "standup" voice command.
- Registers the bridge in `claude_desktop_config.json` after saving a timestamped backup.
- Links the `agentic-voice-relay` skill into `~/.claude/skills` when Claude Code is set up.
- Starts the bridge to check it, lists your Orca projects, and offers to restart Claude Desktop.

```bash
npx github:TimMikeladze/agentic-voice-relay --yes          # accept every default and install missing tools
npx github:TimMikeladze/agentic-voice-relay --no-install   # never run installers
npx github:TimMikeladze/agentic-voice-relay check          # start the bridge against your config and report errors
```

Setup migrates an install from before the rename to agentic-voice-relay. It replaces the `agent-bridge` entry in `claude_desktop_config.json`, copies `~/.config/agent-bridge/config.yaml` and `~/.local/state/agent-bridge/tasks.yaml` into `~/.agentic-voice-relay` when the new files don't exist, and removes the old `agent-bridge` skill link. The old files stay in place.

Run it again to update. A second run keeps your config edits and doesn't touch the Desktop registration when nothing changed. Without a terminal (in CI, for example) it asks nothing, installs nothing and doesn't restart Desktop.

From a clone, `bun install` and `bun run setup` run the same wizard, but register the checkout in place, so `bun run build` and a Desktop restart pick up code changes.

### Install with a skill

```bash
npx skills add TimMikeladze/agentic-voice-relay -g
```

This installs the `agentic-voice-relay` skill with the [skills CLI](https://skills.sh) for Claude Code, Codex, Cursor and the other agents it supports. Then ask your agent to "set up Agentic Voice Relay". It runs setup, asks you which missing tools to install, and fills in the config. The same skill edits voice commands later and troubleshoots missing tools in Claude Desktop.

## Configure

Edit `~/.agentic-voice-relay/config.yaml`. `AGENTIC_VOICE_RELAY_HOME` moves the whole directory (config, task registry and copied app). To register a file in another location, run setup with `AGENTIC_VOICE_RELAY_CONFIG=/path/to/config.yaml` set.

All settings are optional. The installer adds a `# yaml-language-server: $schema=...` line pointing at [config.schema.json](config.schema.json), which gives autocomplete and type errors in editors that use the YAML language server (VS Code with the Red Hat YAML extension, Zed). `bun run build` regenerates the schema from the zod schema in `config.ts`. The schema can't express cross-field rules, such as undeclared placeholders or unknown command tools; the server reports those at startup.

Paths can start with `~/` or be relative to the YAML file. Every key, with its default:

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
    # Shell command run in the worktree with the prompt as one argument, instead of Orca's launcher.
    # Can be a function or alias from your shell config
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

A requested agent takes precedence over the project's agent, the global agent, and Orca's default. A request for a different agent than the project's uses Orca's native launcher instead of `launchCommand`. Existing `AGENTIC_VOICE_RELAY_DEFAULT_AGENT`, `AGENTIC_VOICE_RELAY_PROJECTS_ROOT`, `AGENTIC_VOICE_RELAY_ADAPTERS`, `AGENTIC_VOICE_RELAY_MAX_OUTPUT`, and adapter `*_BIN` environment overrides are supported.

### Launch commands

`launchCommand` is a shell command. Write it the way you'd type it in a terminal, without the prompt:

```yaml
projects:
  my-app:
    launchCommand: my-launcher --model opus
```

The bridge opens an Orca terminal in the worktree and runs this line in it:

```sh
"${SHELL:-/bin/sh}" -lic 'my-launcher --model opus "$1"' launchCommand '<prompt>'
```

`-lic` starts your shell as a login and interactive shell, the same mode as Orca's own terminals, so it reads the same startup files (`~/.zshrc`, `~/.bash_profile`). Functions and aliases defined there resolve. The prompt is appended as the last argument and arrives as one argument, whatever quotes, `$` or newlines it contains.

`$SHELL` is expanded in the terminal, so a worktree on a remote host uses that host's shell. `/bin/sh` is used when `SHELL` is unset. bash only reads `~/.bashrc` here if `~/.bash_profile` sources it.

The line is POSIX shell syntax, so the terminal's shell has to be zsh, bash, ksh or sh. fish isn't supported.

## Custom instructions and voice commands

The bridge doesn't hear you. Claude Desktop transcribes speech and picks tools based on the server's instructions and tool descriptions, so this is where customization goes.

`instructions` is appended to the bridge's built-in instructions, which Claude Desktop receives when it connects:

```yaml
instructions: |
  Keep spoken replies to one sentence.
  "The app" means the chattable project.
  Ask before starting more than three tasks at once.
# Optional - Drop the built-in text and use only yours
# instructionsMode: replace
```

The built-in text covers tool choice, approval and target rules. With `instructionsMode: replace` you have to restate whatever of that you still want.

`commands` adds tools of your own. The key is the tool name. `triggers` are phrases added to the tool description and listed in the instructions, so Claude calls the tool when you say one of them.

```yaml
commands:
  # Returns the prompt to Claude, which follows it
  standup:
    description: Summarize every running task.
    triggers: ["standup", "what's everyone doing"]
    prompt: Call tasks, then check_in on anything waiting on me. One sentence per task.

  # Runs an existing tool with preset arguments
  fix-lint:
    description: Start a lint fix in a project.
    triggers: ["fix lint in <project>"]
    params:
      project: Orca project name
      agent: { description: Agent ID, optional: true }
    tool: orca_start_task
    args:
      project: "{project}"
      prompt: Run the linter and fix every error in {project}. Commit when clean.
      agent: "{agent}"
```

Say "standup" or "fix lint in chattable". `{name}` placeholders in `prompt` and `args` are filled from `params`. Every param is a string and required unless `optional: true`. An arg that is exactly an optional placeholder is dropped when you don't give it, so the tool's own default applies. With both `tool` and `prompt`, the prompt is appended to the tool output.

A command keeps its tool's read-only and approval flags. `confirmed` can't be preset in `args`, so commands on approval-gated tools still need your yes. The server refuses to start on an unknown tool, a missing or unknown arg, a placeholder in a non-string arg, an undeclared placeholder, or a name taken by another tool. Run `npx github:TimMikeladze/agentic-voice-relay check` (or `bun run check-config` in a clone) to see the error. Pass a path to check another file.

Config is read at startup. Quit and reopen Claude Desktop after editing it.

The `agentic-voice-relay` skill makes these edits for you. Setup links it for Claude Code. Ask "add a voice command that…".

### Command recipes

[config.example.yaml](config.example.yaml) has these commands. Copy the ones you want into your config. Each one returns a plan that Claude carries out with the bridge's tools, so you can say it and walk away.

| Say | What Claude does |
|---|---|
| "brief me" | For every project with a voice task: `orca_status`, plus `claude_ask` running `gh pr list` and `gh run list`. Then a spoken briefing under six sentences, most urgent first: tasks waiting on you, red CI on main, PRs to review, what's still running. |
| "catch me up on my-app" | `check_in` on the project's agents and a `claude_ask` over git log, open PRs and recent CI runs, combined into five sentences or fewer. |
| "build dark mode in my-app" | Starts an Orca task that writes a spec in `docs/`, opens a draft PR and builds it. When the pieces are large and independent the agent stops after the spec. Claude then reads you the pieces and, on your yes, starts one Orca task per piece based on the spec branch. Say "with codex" to pick the agent. |
| "wrap up" | One sentence per finished or idle task with its PR link, then asks which sessions to stop. Stopping still needs your approval per session. Ends with what's running or waiting on you. |

"brief me" and "catch me up" need `gh` logged in. `claude_ask` runs Claude Code in plan mode, which can run `gh` and `git` but edits nothing.

## Use Orca from Claude

All operations on a project, worktree, or terminal require an explicit, unambiguous target. Use `orca_projects` and `orca_worktrees` to find targets. Terminal operations verify that the handle belongs to the requested worktree. Use worktree selectors such as `id:<repo-id>::<absolute-worktree-path>`.

| Tool | Operation |
|---|---|
| `orca_create_worktree` | Create a checkout using `project`, `branch`, and `base_branch`. Set `fetch_first` to fetch in the local repo first. Use a base like `origin/main` to start from a fetched ref. |
| `orca_start_task` | Create a worktree and start an agent. Give a `project` and `prompt`, and optionally `name`, `agent`, `base_branch`, and `fetch_first`. |
| `orca_launch_agent` | Start an agent in an existing `worktree` with a `prompt`. Optionally set `agent` or a task `name`. |
| `orca_new_terminal` | Open a kept-open terminal in a `worktree` with optional `command`, `title`, and `focus`. |
| `orca_status` | Report waiting, blocked, unread, and completed activity for a selected `project` or `worktree`. |
| `orca_terminals` | List terminal handles belonging to the specified `worktree`. |
| `orca_read_terminal` | Read the raw Orca tail using `worktree`, `terminal`, and `lines`. |
| `orca_run` | Run a command in a specified idle POSIX shell terminal, wait, and return its output. Set `timeout_ms` to change the 60-second wait. On timeout, the command may still be running. |
| `orca_send` | Send `text` to the agent in a specified terminal. Uses `--wait-submit` and distinguishes refusal, input acceptance, and an observed turn start. |
| `orca_switch_tab` | Show the tab containing the specified terminal. |
| `orca_close_tab` / `orca_stop_agent` | Close the whole tab or the selected terminal pane, respectively. Both require explicit approval. |
| `orca_worktree_set` | Set `display_name`, `parent_worktree` or `no_parent`, board `status`, or `unread`. |
| `orca_worktree_move` | Move a local linked checkout to `destination` and verify its new Orca address. Requires approval and a worktree without live terminals or agents. |

Custom local worktree paths use Git and Orca's exact checkout discovery. Orca's external-worktree settings control sidebar visibility. Orca's create-time hooks run on native Orca creation. After a Git move, reopen or restore any Orca tabs or metadata that stayed associated with the old path.

An agent launch reports if the process started and Orca could not confirm that the prompt reached it. Check the existing session before retrying.

## Check in on tasks

Ask “What voice tasks are running?” to call `tasks`. Ask “Check in on the sample app” to call `check_in` with a project, task name, or ID. If multiple sessions match, pass a task ID or copy the exact Orca session selector from the tool’s choices.

`tasks` reports the live title and state and flags Orca's waiting, blocked, and unread work as “waiting on you.” `check_in` adds up to 60 recent output lines by default. It can discover an existing Orca session in a named project when there is no registry match.

Orca starts and accepted follow-ups, and Claude Code, Codex, and generic tmux starts write records to `~/.agentic-voice-relay/tasks.yaml`. The registry includes the submitted prompts. The bridge prunes entries once it confirms their sessions are gone. Entries survive incomplete Orca inventories and remain tied to the tmux socket where the task started. Orca and tmux continue to own the sessions themselves.

## Develop

```bash
bun run typecheck
bun run test
```

The suite builds the server, runs `bun test`, and exercises Node, fake CLIs, temporary Git repositories, and an isolated tmux socket. See [adapter authoring](docs/adapter-authoring.md) to add an app. [The implementation plan](docs/PLAN.md) documents the runtime and tool contracts.
