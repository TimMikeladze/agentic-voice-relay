---
name: agent-voice-relay
description: Set up, configure and troubleshoot Agent Voice Relay, the local MCP server that lets Claude Desktop drive coding agents (Orca, Claude Code, Codex, tmux) by voice. Use when installing or updating the bridge, adding or changing a voice command, trigger phrase or the bridge's custom instructions, changing a project's default agent, launcher or worktree path, or when the bridge's tools are missing from Claude Desktop.
---

# Agent Voice Relay

Agent Voice Relay runs on macOS. Claude Desktop starts it; nothing else needs to stay running.

The CLI is `npx github:TimMikeladze/agent-voice-relay <command>` with `setup` (default), `check [path]` and `serve`. Once installed, `node <install>/dist/cli.js` is the same CLI without a download. The install is the directory named by the `# yaml-language-server: $schema=` line at the top of the config, minus `config.schema.json`: `~/.local/share/agent-voice-relay/app`, or a git checkout for a development install.

The config is `~/.config/agent-voice-relay/config.yaml` (or `$XDG_CONFIG_HOME/agent-voice-relay/config.yaml`). An `AGENT_VOICE_RELAY_CONFIG` in the `agent-voice-relay` entry of `~/Library/Application Support/Claude/claude_desktop_config.json` overrides that path.

## Set up or update

Your shell has no TTY, so setup asks nothing; the user answers through you.

1. Run `npx github:TimMikeladze/agent-voice-relay setup --no-install`. It copies the bridge, writes the config, registers it with Claude Desktop (after a backup), links this skill for Claude Code, and checks that the bridge starts. Done when the output ends with `Done.` after `ok  Bridge starts`.
2. For each tool the output lists as `missing` with an install command, ask the user whether to install it, quoting the command. Run the ones they approve, then run step 1 again.
3. Ask which agent Orca should start by default and where their projects live if the config has no `defaultAgent` or `projectsRoot`. Apply the answers with the config steps below.
4. Tell the user to quit and reopen Claude Desktop, then say "What's running?". If they ask you to restart it: `osascript -e 'quit app "Claude"'`, wait for it to exit, `open -a Claude`.

## Edit the config

1. Read the config, `<install>/config.schema.json` and [config.md](config.md). The schema is the source of truth for keys and types.
2. Turn the request into YAML, keeping the user's words for trigger phrases and prompts. For a command that runs a tool, read that tool's `params` and `required` in `<install>/dist/adapters/<adapter>.js` (`orca_start_task` is action `start_task` in `orca.js`; `tasks` and `check_in` are in `dist/server.js`).
3. Edit the file in place, keeping comments and the schema line. Change only the keys the request names.
4. Run `node <install>/dist/cli.js check`. Done when it prints `Config OK` and lists any new command under `Commands`. On failure, fix the field it names and run it again.
5. Tell the user to restart Claude Desktop and give one phrase to try.

## Tools missing in Claude Desktop

Work down this list and stop at the first failure:

- `node <install>/dist/cli.js check` passes.
- The `agent-voice-relay` entry in `claude_desktop_config.json` has a `command` that exists and an `args` path to `<install>/dist/server.js`. Running setup again repairs a moved install or a changed Node path.
- `~/Library/Logs/Claude/mcp-server-agent-voice-relay.log` shows why the last start failed.
- Claude Desktop was restarted after the last change.
