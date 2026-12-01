---
name: agent-bridge-config
description: Edit Agent Bridge's config.yaml, the settings Claude Desktop's bridge reads at startup. Use when adding or changing a voice command, trigger phrase, the bridge's custom instructions (system prompt), a project's default agent, launcher or worktree path, or any other bridge setting.
---

# Edit the Agent Bridge config

The file is `~/.config/agent-bridge/config.yaml`, or `$XDG_CONFIG_HOME/agent-bridge/config.yaml`. If Claude Desktop's `claude_desktop_config.json` sets `AGENT_BRIDGE_CONFIG` for the `agent-bridge` server, that path wins.

The repo is the directory holding `config.schema.json`, named by the `# yaml-language-server: $schema=` line at the top of the config. It's usually `~/workspace/agent-bridge`.

## Steps

1. Read the config, the repo's `config.schema.json`, and the README section "Custom instructions and voice commands". The schema is the source of truth for keys and types; the README has the rules the schema can't express.
2. Turn the request into YAML. Keep the user's words for trigger phrases and prompts. For a command that runs a tool, read that tool's `params` and `required` in `adapters/<adapter>.ts` (tool `orca_start_task` is action `start_task` in `adapters/orca.ts`; `tasks` and `check_in` are in `server.ts`). Every required argument has to be set in `args` or filled from a param.
3. Edit the file in place, keeping comments and the schema line. Touch only the keys the request names.
4. Run `bun run check-config` in the repo. Done means it prints `Config OK` and the new command appears under `Commands`. On failure, fix the field it names and run it again.
5. Tell the user to quit and reopen Claude Desktop, and give one phrase to say to try the change.

## Gotchas

- A command's `args` can't contain `confirmed`. Commands on approval-gated tools still ask the user.
- Every param is a string. A placeholder can only feed a string argument; set integers and booleans as literal values.
- `instructionsMode: replace` drops the built-in instructions about approvals and targets. Use it only when asked, and carry over the rules the user still wants.
- A command name can't match an existing tool such as `tasks` or `orca_status`.
