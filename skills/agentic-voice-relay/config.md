# Config reference

Rules the JSON Schema can't express. The server refuses to start when one is broken, and `check` names the field.

## instructions

`instructions` is appended to the bridge's built-in instructions, which Claude Desktop reads when it connects. `instructionsMode: replace` drops the built-in text, which covers approvals, explicit targets and tool choice. Use it only when the user asks, and carry over the rules they still want.

## commands

Each key is a tool name (letters, digits, `_`, `-`) and can't match an existing tool such as `tasks` or `orca_status`.

```yaml
commands:
  standup:                        # prompt only: Claude follows the returned text
    description: Summarize every running task.
    triggers: ["standup", "what's everyone doing"]
    prompt: Call tasks, then check_in on anything waiting on me. One sentence per task.
  look-into:                      # runs a tool with preset arguments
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

- Every `{name}` in `prompt` or `args` must be declared in `params`. Params are strings, so a placeholder can only feed a string argument; set integers and booleans as literal values.
- An arg that is exactly an optional placeholder is dropped when the user doesn't give it, so the tool's default applies.
- `args` must set every argument the tool requires, and only arguments it accepts.
- `args` can't contain `confirmed`. A command on an approval-gated tool still asks the user.
- With both `tool` and `prompt`, the prompt is appended to the tool output.

## projects

Keys are Orca repo names, IDs or paths. `defaultAgent` is an Orca agent ID such as `claude` or `codex`. `launchCommand` is a shell command run in the worktree as `"$SHELL" -lic '<launchCommand> "$1"'` with the prompt as `$1`. It can be a function or alias from the user's shell config and needs no `zsh -ic` wrapper. It needs a POSIX-style shell, so not fish. `worktreeRoot` is a parent directory; `<name>` or `{name}` places the task's slug.
