# Agentic Voice Relay implementation plan

## Bun and TypeScript

- Use Bun for dependency management, lockfile, and the test runner. Compile all server, installer, adapter, and fixture sources with strict TypeScript. Run the compiled server with Node 18 or newer. Use `bun:test` in tests.
- Keep adapter discovery extensible. Load one tool per declared adapter action and preserve external JavaScript adapter support. Pass executable options as separate arguments. Keep protocol and Desktop registration compatible with their JSON interfaces.
- Verify a frozen install, production build, strict type check, and the full Bun suite. Run representative tests using Node 18 and read-only smoke checks against the installed Orca CLI.

## Configuration and agent resolution

- Load typed, runtime-validated YAML from `~/.agentic-voice-relay/config.yaml`, `$AGENTIC_VOICE_RELAY_HOME/config.yaml`, or `AGENTIC_VOICE_RELAY_CONFIG`. Preserve the installer backup and migration from the previous environment settings.
- Support global `defaultAgent`, `projectsRoot`, `adaptersDir`, `maxOutput`, `binaries`, `stateFile`, and a `projects` mapping with `defaultAgent`, `launchCommand`, and `worktreeRoot` overrides. Expand home and resolve relative filesystem paths from the YAML directory. Look up a project using the explicit Orca repo's ID, path, or name.
- Select the per-request agent when given, then the project's default, then the bridge's configured default, then Orca's installed default. Report a missing or ambiguous native default. A project launcher is a shell command. It runs in its target worktree through the terminal host's login shell, with the prompt as one argument. See [launch command shell](launch-command-shell.md). An override to another agent uses Orca's native launch.
- Support `instructions` (appended to the built-in MCP instructions, or replacing them with `instructionsMode: replace`) and `commands`, which publish configured prompts or preset tool calls as tools with trigger phrases. See [voice commands](voice-commands.md).
- Provide an example of the requested setup in a separate YAML file. Runtime code and defaults have no user-specific paths, agents, launchers, or projects.

## Orca tools

| Tool | Input and behavior | Verification |
|---|---|---|
| `orca_new_terminal` | Require a resolved worktree. Honor the optional startup command, title, and focus. Pass `--keep-open`. | CLI arguments and target refusal |
| `orca_create_worktree` | Resolve a project, create a named Git branch from an explicit base, and optionally fetch first. Apply the configured worktree location. | Exact location and ref, native fallback, and failure before creation |
| `orca_launch_agent` | Require an existing worktree and prompt. Apply project and agent resolution, return the launch receipt, and record the session. | Native, custom, and overridden launches |
| `orca_start_task` | Apply the same project settings for new worktrees and save the actual launch identity. | Native default, overrides, configured location and launcher |
| `orca_run` | Verify a terminal belongs to the chosen worktree. Run one shell command, wait for completion, and return its bounded output and exit status when available. | Captured output, timeout without resending, and wrong-target refusal |
| `orca_send` | Verify the worktree and terminal, use `--wait-submit`, return accepted versus observed turn start, and record accepted input. | Accepted and observed delivery, failed delivery, and wrong-target refusal |
| `orca_switch_tab` | Use `terminal switch` with the verified handle. | Explicit target and CLI arguments |
| `orca_close_tab`, `orca_stop_agent` | Require explicit approval. Close the whole tab or the selected agent terminal, respectively. | Approval gate and terminal membership |
| `orca_worktree_set` | Apply display name, parent or `--no-parent`, status, and optional unread status to one resolved worktree. Resolve a parent independently. | Conflicting parent options and exact destinations |
| `orca_worktree_move` | Require approval, resolve the local Git worktree and destination, move it, and verify Orca sees the new path. | Real temporary Git move, Orca refresh, and refusal on invalid or missing targets |
| `orca_status` | Show the state and title for an explicit project or worktree, including unread status. | Missing and ambiguous targets, waiting and unread states |
| `orca_read_terminal` | Keep the low-level bounded output endpoint. Require an explicit worktree and a handle in it. | Correct target and line limit |

Refuse missing or ambiguous targets before side effects. Use Orca's exact repo, worktree and terminal identities. Do not infer a target from the caller's current workspace. Keep approval gates for destructive operations. Validate upstream receipts and surface failure stages if an operation creates something before a later step fails.

## Tasks and check-ins

- Store the local registry as typed YAML at `~/.agentic-voice-relay/tasks.yaml`. Write a uniquely identified record after each successful start or accepted Orca send. Include the app, project, worktree path, typed session location, agent, prompt, name, and timestamp. Cover Orca launches, Claude Code, Codex, and generic tmux sessions.
- Serialize concurrent updates with a disk lock and use atomic replacement of private files. Preserve malformed files and surface validation errors. Prune only sessions whose disappearance can be confirmed. Keep entries if a provider is unavailable or its listing is incomplete.
- Expose `tasks` with live state and title. Map Orca's waiting or blocked states and unread flags to “waiting on you.” For tmux, use the current pane state and output.
- Resolve `check_in` by exact ID, task name, or project name. Select the latest entry for one session. Return choices for multiple distinct sessions. Without a registry match, find the project in Orca and use agent and terminal inventory from its worktrees. Use about 60 lines by default and strip ANSI and spinner fragments. Read native chats through the agent transcript if the launch has a chat ID.
- Test persisted records and concurrent writes, confirmed pruning, project and ID selection, no-registry fallback, ambiguity, and unavailable providers.

## Onboarding

- Ship a `agentic-voice-relay` bin whose default `setup` wizard checks and offers to install tools, installs a stable copy, writes the config, registers Claude Desktop, links the skill, and checks the server. See [onboarding](onboarding.md).

## Documentation and integration

- Update the README with installation, configuration, commands, and examples. Document how to author and test a pluggable adapter, including typed task recording.
- Run all tests after integrating the feature. Commit locally to main in sensible commits. Leave remote branches untouched.

## Review fixes

- Validate MCP request envelopes and tool arguments before dispatch. Ignore notifications without invoking a tool, return protocol errors for malformed calls, and preserve the connection for subsequent requests. Verify CLI failures are reported as tool errors and duplicate adapter registrations are refused. Validate the existing Claude Desktop registration before migrating or writing it.
- Verify literal tmux arguments, unique session selection, and stable registry lookups when pane paths contain separators. Persist the tmux socket and inspect the recorded pane to distinguish unavailable sessions from confirmed removals.
- Check the installed Orca CLI's wait, launch, and send receipts. Retain registry rows when inventory omits an execution host. Make ambiguities in fresh Orca check-ins resolvable with explicit scoped session selectors. Keep Bun-specific APIs confined to the test runner import.
