# Launch command shell

`launchCommand` is a plain shell command. `launchCommand: aic` works when `aic` is a function or alias in the user's shell config, without a `zsh -ic '... "$1"' name` wrapper in YAML.

## Approach

`launchInWorktree` in `adapters/_orca-launch.ts` passes this line to `orca terminal create --command`:

```sh
"${SHELL:-/bin/sh}" -lic '<launchCommand> "$1"' launchCommand '<prompt>'
```

- `$SHELL` is left for the terminal to expand. Orca runs the line in the terminal's own shell. The bridge runs under Claude Desktop's environment and a worktree can live on a paired or SSH host, so `process.env.SHELL` can name a shell from the wrong machine. Orca exports `SHELL` in its terminals.
- `-l` and `-i` match Orca's terminals, which run `$SHELL -l` interactively. bash reads `~/.bash_profile` with `-lic` and `~/.bashrc` with `-ic`. zsh reads `~/.zshrc` with both. Matching the terminal means a command that works when typed in an Orca terminal works as a `launchCommand`.
- The inner script and the prompt are each single-quoted by `shellArgument`. The prompt reaches the command as `$1`, so it is never parsed as shell. A `launchCommand` that contains single quotes survives because the whole inner script is quoted.
- `/bin/sh` is the fallback when `SHELL` is unset.

An existing `launchCommand: zsh -ic 'aic "$1"' aic` keeps working. It becomes the inner script and receives the prompt as its own `$1`.

## Limitations

- The line is POSIX shell syntax. A fish login shell can't parse `${SHELL:-/bin/sh}` or expand `"$1"`. Windows hosts aren't covered either.
- Login files run a second time inside the terminal. A `~/.zprofile` that prints or starts something does it again for each launch.
- In my runs Orca 1.4.284 typed a one-line `--command` into the terminal's interactive login shell, and sourced a command containing a newline from a temporary script in that same shell. A function already resolves there in a visible terminal. The wrapper doesn't depend on that.

## Tests

`test/check-in.test.ts` asserts the exact line sent to Orca, then executes that line under zsh and bash with startup files in a temporary home. A function, an alias and the old `-ic` wrapper each have to receive a prompt with quotes, `$`, `;`, a newline and a leading `-` as exactly one argument. A third case runs it with `SHELL` unset.
