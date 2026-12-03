# Configuration

The config lives at `~/.agentic-voice-relay/config.yaml`. It's read when Claude Desktop starts the relay, so quit and reopen Claude Desktop after an edit.

Every key, with its default, is in the [README](../README.md#configure).

`AGENTIC_VOICE_RELAY_HOME` moves the whole directory (config, task registry and copied app). To register a config file somewhere else, run setup with `AGENTIC_VOICE_RELAY_CONFIG=/path/to/config.yaml` set. The `AGENTIC_VOICE_RELAY_DEFAULT_AGENT`, `AGENTIC_VOICE_RELAY_PROJECTS_ROOT`, `AGENTIC_VOICE_RELAY_ADAPTERS`, `AGENTIC_VOICE_RELAY_MAX_OUTPUT` and adapter `*_BIN` environment overrides still work.

To check a config without restarting Desktop:

```bash
npx github:TimMikeladze/agentic-voice-relay check   # or bun run check-config in a clone. Pass a path to check another file
```

The server refuses to start on a config error such as an unknown tool or an undeclared placeholder, and `check` names the field.

## Start agents with your own command

`launchCommand` replaces Orca's launcher for a project. Write the command the way you'd type it in a terminal, without the prompt:

```yaml
projects:
  my-app:
    # A function in ~/.zshrc that starts Claude Code on the work account
    launchCommand: claude-work
```

The relay opens an Orca terminal in the worktree and runs this line in it:

```sh
"${SHELL:-/bin/sh}" -lic 'claude-work "$1"' launchCommand '<prompt>'
```

Your shell starts as a login and interactive shell, the same mode as Orca's own terminals, so functions and aliases from `~/.zshrc` or `~/.bash_profile` resolve. The prompt arrives as one argument, whatever quotes, `$` or newlines it contains. The shell has to be zsh, bash, ksh or sh. fish isn't supported.

Asking for a different agent than the project's uses Orca's launcher instead. [Launch command shell](launch-command-shell.md) explains the line and its limitations.

## Custom instructions

The relay doesn't hear you. Claude picks tools from the relay's instructions and tool descriptions, so that's where customization goes.

`instructions` is appended to the relay's built-in instructions:

```yaml
instructions: |
  Keep spoken replies to one sentence.
  "The dashboard" means the my-app project.
  Ask before starting more than three tasks at once.
# Optional - Drop the built-in text and use only yours
# instructionsMode: replace
```

The built-in text covers tool choice, approval and target rules. With `instructionsMode: replace` you have to restate whatever of that you still want.

## Voice commands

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

A command keeps its tool's approval rule, so one built on an approval-gated tool still needs your yes. [Voice commands](voice-commands.md) has every rule.

### Command recipes

[config.example.yaml](../config.example.yaml) has these commands. Copy the ones you want into your config. Each one returns a plan that Claude carries out with the relay's tools.

| Say | What Claude does |
|---|---|
| "brief me" | Gives a spoken briefing across your projects, most urgent first: tasks waiting on you, red CI on main, PRs to review, what's still running. |
| "catch me up on my-app" | Summarizes what changed in the last few days, what's in flight and what's blocked, in five sentences or fewer. |
| "build dark mode in my-app" | Starts an agent that writes a spec, opens a draft PR and builds it. When the pieces are large and independent, the agent stops after the spec and Claude asks whether to build them in parallel. Say "with codex" to pick the agent. |
| "wrap up" | Reads one sentence per finished or idle task with its PR link, then asks which sessions to stop. |

"brief me" and "catch me up" need `gh` logged in. `claude_ask` runs Claude Code in plan mode, which can run `gh` and `git` but edits nothing.
