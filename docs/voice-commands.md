# Custom instructions and voice commands

Claude Desktop hears the user, not the bridge. Everything here works by putting text in front of the Desktop model: the MCP `instructions` string from `initialize` and the tool descriptions from `tools/list`.

## Instructions

- `instructions` in `config.yaml` is appended to the bridge's built-in instructions.
- `instructionsMode: replace` drops the built-in text. It covers tool choice, approval and target rules, so a replacement has to restate whatever of that still matters.
- The configured commands are listed after the instructions in either mode.

## Commands

- `commands` maps a tool name (`^[a-zA-Z0-9_-]{1,64}$`) to `description`, optional `triggers`, optional `params`, and at least one of `prompt` or `tool`.
- Each command is an MCP tool. Its description includes the trigger phrases, and the instructions repeat them.
- `params` maps a name to a description string or `{ description, optional }`. Every param is a string. `{name}` placeholders in `prompt` and string `args` values are filled from them. An undeclared placeholder is a config error.
- `prompt` only: the call returns the filled prompt, which Claude follows. It's read-only.
- `tool` with `args`: the call runs an existing bridge or adapter tool through the normal argument checks. An arg that is exactly `{name}` is omitted when an optional param is missing. A `prompt` alongside is appended to the tool output.
- A command inherits `readOnly` and `needsApproval` from its tool. `confirmed` can't be preset in `args`; the command exposes it like the tool does, so the approval gate still applies.
- Startup fails on an unknown tool, a tool that is another command, an arg the tool doesn't accept, a required arg left out, a placeholder in a non-string arg, a literal arg of the wrong type, or a name that collides with an existing tool.

## Not included

- Hot reload. Config is read at startup; quit and reopen Claude Desktop after an edit.
- A preamble added to prompts sent to coding agents. Each project's AGENTS.md or CLAUDE.md covers that.
