# Orca tools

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
