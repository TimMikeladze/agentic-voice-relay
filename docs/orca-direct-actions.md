# Orca worktree and terminal actions

1. Resolve an explicit registered repo for `orca_create_worktree`. Require a branch and base ref, use the repo ID and `--no-parent`, and leave agent launch and prompts out of the command. If requested, fetch in that repo first and stop if it fails.
2. Resolve an explicit worktree address for `orca_new_terminal` and `orca_read_terminal`. Start terminals with `--keep-open`. Before reading, match the supplied handle exactly in that worktree's terminal list. Pass the requested line count through as `--limit`.
3. Publish the three tools to the voice client and document how to provide exact targets. Test successful CLI arguments, omitted targets, active/current selectors, duplicate matches, and handles from other worktrees.
