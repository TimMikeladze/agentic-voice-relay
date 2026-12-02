# Onboarding

One command sets up the bridge, asks before installing anything, and leaves Claude Desktop ready to use.

```bash
npx github:TimMikeladze/agentic-voice-relay      # while the repo is private; needs GitHub access
npx agentic-voice-relay            # after an npm release (not published)
```

## Distribution

- The package has a `agentic-voice-relay` bin with `setup` (default), `check`, and `serve`. `prepare` builds with `tsc` and `node`, so a git install works without Bun.
- `private: true` stays until a release is decided. `agentic-voice-relay` is free on npm as of 2026-12-01.
- One skill, `skills/agentic-voice-relay`, covers setup, config edits and troubleshooting. It ships inside the package, the wizard links it for Claude Code, and `npx skills add TimMikeladze/agentic-voice-relay` installs it for any agent the skills CLI supports. An agent shell has no TTY, so the skill runs setup with `--no-install` and asks the user before each install command.
- A Claude Desktop extension bundle (`.mcpb`) is a possible later one-click option. Not built.

## Install location

- Run from a git checkout: register the checkout's `dist/server.js` in place.
- Anything else (npx cache, tarball): copy `package.json`, `dist` (without `dist/test`), `config.schema.json`, `config.example.yaml`, `README.md`, `skills/`, and the runtime dependencies resolved from the package into `~/.agentic-voice-relay/app` (`$AGENTIC_VOICE_RELAY_HOME/app` if set), swapping the directory in one rename. Desktop never points into the npx cache. `AGENTIC_VOICE_RELAY_INSTALL_MODE=copy` forces a copy for tests.

## Wizard steps

1. Preflight, no writes: macOS only; parse the Desktop registration and `config.yaml`.
2. Tools: Claude Desktop (`brew install --cask claude`), tmux (`brew install tmux`), Claude Code (`brew install --cask claude-code`), Codex (`brew install --cask codex`), Orca (no installer; Homebrew's `orca` cask is an unrelated plotly tool). One yes per install, showing the command. Without Homebrew, print its install line instead of running it.
3. Copy the app if needed.
4. Config: migrate env settings, write or update the schema line, ask for a default agent if unset, offer a starter `standup` command if there are no commands.
5. Register with Desktop after a timestamped backup.
6. Link `~/.claude/skills/agentic-voice-relay` when `~/.claude` exists. Ask before replacing anything already there. Remove a dangling `agent-bridge-config` link from earlier versions.
7. Check: start the registered server and count tools; list Orca projects when Orca is configured.
8. Offer to restart Claude Desktop if it's running. Never without an interactive yes.

## Migrating from agent-bridge

Setup migrates an install from before the rename to agentic-voice-relay. It replaces the `agent-bridge` entry in `claude_desktop_config.json`, copies `~/.config/agent-bridge/config.yaml` and `~/.local/state/agent-bridge/tasks.yaml` into `~/.agentic-voice-relay` when the new files don't exist, and removes the old `agent-bridge` skill link. The old files stay in place.

## Modes

- Interactive (TTY): prompts as above.
- `--yes`: accept every default and install, still no Desktop restart.
- `--no-install`: never run installers.
- No TTY and no `--yes`: no prompts, installs, restarts, or new config keys. Same result as the old `install:desktop`.
- Re-running is safe: user edits in `config.yaml` are kept, and unchanged steps report "ok".
