import { randomUUID } from "node:crypto";
import * as z from "zod";
import { execOrca, explicitTarget, OrcaCommandError, orcaTextFlag, resolveWorktree, verifyTerminal } from "./_orca-targets.js";
import type { Action, AdapterContext, ToolArguments } from "./_types.js";

const terminalParams = {
  worktree: { type: "string", description: "Explicit Orca worktree selector that owns the terminal." },
  terminal: { type: "string", description: "Exact terminal handle from orca_terminals or orca_new_terminal." },
};
const requiredTerminal = ["worktree", "terminal"];

async function terminalTarget(ctx: AdapterContext, args: ToolArguments) {
  const worktree = explicitTarget(args.worktree, "worktree");
  const handle = explicitTarget(args.terminal, "terminal handle");
  const target = await resolveWorktree(ctx, worktree);
  const terminal = await verifyTerminal(ctx, target, handle);
  return { handle, terminal, targetArgs: [...target.environmentArgs, "--terminal", handle] };
}

const cursor = z.string().regex(/^\d+$/).nullable();
const terminalRead = z.object({
  terminal: z.object({
    status: z.enum(["running", "exited", "unknown"]),
    tail: z.array(z.string()),
    nextCursor: cursor,
    latestCursor: cursor.optional(),
    truncated: z.boolean(),
    limited: z.boolean().optional(),
  }),
});
const sendReceipt = z.object({ send: z.object({ accepted: z.literal(true) }) });
const exitReceipt = z.object({ wait: z.object({ condition: z.literal("exit"), satisfied: z.literal(true), status: z.literal("exited") }) });
const incompleteExitReceipt = z.object({ wait: z.object({ condition: z.literal("exit"), satisfied: z.literal(false) }) });
const switchReceipt = z.object({ focus: z.object({ navigated: z.boolean().optional() }) });
const runningCommands = new Set<string>();

const shellQuote = (value: string) => `'${value.replace(/'/g, `'"'"'`)}'`;

function wrapCommand(command: string, marker: string) {
  const encoded = command.replace(/\\/g, "\\\\").replace(/\r/g, "\\r").replace(/\n/g, "\\n").replace(/\t/g, "\\t");
  // Keep the wrapper on one input line and make its echoed text differ from the output markers.
  const script = `printf '\\n%s%s\\n' "$2" begin; sh -c "\${1%.}"; status=$?; printf '\\n%s%s:%s\\n' "$2" end "$status"`;
  return `command sh -c ${shellQuote(script)} agentic-voice-relay "$(command printf '%b.' ${shellQuote(encoded)})" ${shellQuote(marker)}`;
}

async function readTerminal(ctx: AdapterContext, target: string[], options: string[], timeoutMs?: number) {
  const { result } = await execOrca(ctx, ["terminal", "read", ...target, ...options], { timeoutMs });
  return terminalRead.parse(result).terminal;
}

async function waitForExit(ctx: AdapterContext, target: string[], timeoutMs: number) {
  try {
    const { result } = await execOrca(ctx, [
      "terminal", "wait", ...target, "--for", "exit", "--timeout-ms", String(timeoutMs),
    ], { timeoutMs: timeoutMs + 5000 });
    exitReceipt.parse(result);
    return true;
  } catch (error) {
    if (error instanceof OrcaCommandError && (error.code === "timeout" || incompleteExitReceipt.safeParse(error.result).success)) {
      return false;
    }
    throw error;
  }
}

async function collectCommandOutput(ctx: AdapterContext, target: string[], handle: string, startCursor: string, marker: string, timeoutMs: number) {
  const deadline = performance.now() + timeoutMs;
  const begin = `${marker}begin`;
  const end = `${marker}end:`;
  const output: string[] = [];
  let started = false;
  // A command can finish while its shell stays open. Check cursor output between short Orca exit waits.
  let exited = await waitForExit(ctx, target, 1);
  let next = startCursor;
  for (;;) {
    const remaining = Math.ceil(deadline - performance.now());
    const page = await readTerminal(ctx, target, ["--cursor", next, "--limit", "1000"], Math.max(1000, remaining));
    if (page.truncated || page.nextCursor === null) {
      throw new Error(`Orca lost part of the command output in terminal "${handle}".`);
    }
    for (const line of page.tail) {
      if (!started) {
        started = line === begin;
      } else if (line.startsWith(end) && /^\d+$/.test(line.slice(end.length))) {
        const text = output.join("\n");
        const status = Number(line.slice(end.length));
        if (status !== 0) throw new Error(`Command exited with status ${status}.${text ? `\n${text}` : ""}`);
        return text;
      } else {
        output.push(line);
      }
    }
    if (page.limited && page.nextCursor === next) {
      throw new Error(`Orca could not advance the output cursor in terminal "${handle}".`);
    }
    next = page.nextCursor;
    exited ||= page.status === "exited";
    if (page.limited) {
      if (remaining < 1 && !exited) break;
      continue;
    }
    if (exited) throw new Error(`Terminal "${handle}" exited before reporting command completion.`);
    const waitMs = Math.min(500, Math.ceil(deadline - performance.now()));
    if (waitMs < 1) break;
    exited = await waitForExit(ctx, target, waitMs);
  }
  throw new Error(`Timed out after ${timeoutMs} ms waiting for the command in terminal "${handle}". The command may still be running.`);
}

const metadata = z.object({
  display_name: z.string().optional(),
  status: z.string().trim().min(1).refine((status) => !status.startsWith("-"), "Expected an Orca board status ID").optional(),
  unread: z.boolean().optional(),
  parent_worktree: z.string().optional(),
  no_parent: z.boolean().optional(),
});

export const orcaOperations: Record<string, Action> = {
  run: {
    description: "Run a non-interactive shell command in the specified idle POSIX shell terminal. Wait for it to finish and return only its output on success.",
    params: {
      ...terminalParams,
      command: { type: "string", description: "Shell command to run in the terminal's current directory." },
      timeout_ms: { type: "integer", description: "Maximum time to wait for command output in milliseconds. Default 60000." },
    },
    required: [...requiredTerminal, "command"],
    async run(ctx, args) {
      const { command } = args;
      if (typeof command !== "string" || !command.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(command)) {
        throw new Error("A shell command without terminal control characters is required.");
      }
      const timeoutMs = args.timeout_ms === undefined ? 60000 : args.timeout_ms;
      if (typeof timeoutMs !== "number" || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) {
        throw new Error("timeout_ms must be a positive integer no greater than 2147483647.");
      }
      const { handle, terminal, targetArgs } = await terminalTarget(ctx, args);
      if (terminal.agentIdentity || terminal.connected === false || terminal.writable === false) {
        throw new Error(`Terminal "${handle}" must be an idle, writable shell terminal.`);
      }
      const terminalKey = JSON.stringify(targetArgs);
      if (runningCommands.has(terminalKey)) throw new Error(`Another command is already running in terminal "${handle}".`);
      runningCommands.add(terminalKey);
      try {
        const before = await readTerminal(ctx, targetArgs, ["--limit", "1"]);
        const startCursor = before.latestCursor ?? before.nextCursor;
        if (before.status !== "running" || startCursor === null) {
          throw new Error(`Orca could not read a live output cursor for terminal "${handle}".`);
        }
        const marker = `__AGENTIC_VOICE_RELAY_${randomUUID()}__`;
        const { result } = await execOrca(ctx, ["terminal", "send", ...targetArgs, "--text", wrapCommand(command, marker), "--enter"]);
        sendReceipt.parse(result);
        return await collectCommandOutput(ctx, targetArgs, handle, startCursor, marker, timeoutMs);
      } finally {
        runningCommands.delete(terminalKey);
      }
    },
  },

  switch_tab: {
    description: "Show the tab containing the specified Orca terminal.",
    params: terminalParams,
    required: requiredTerminal,
    async run(ctx, args) {
      const { handle, targetArgs } = await terminalTarget(ctx, args);
      const { text, result } = await execOrca(ctx, ["terminal", "switch", ...targetArgs]);
      if (switchReceipt.parse(result).focus.navigated === false) {
        throw new Error(`Orca could not confirm switching to terminal "${handle}".`);
      }
      return text;
    },
  },

  close_tab: {
    description: "Close the whole tab containing the specified Orca terminal, including its split panes.",
    params: terminalParams,
    required: requiredTerminal,
    needsApproval: true,
    async run(ctx, args) {
      const { targetArgs } = await terminalTarget(ctx, args);
      return (await execOrca(ctx, ["terminal", "close", ...targetArgs, "--tab"])).text;
    },
  },

  stop_agent: {
    description: "Stop the agent process by closing its exact Orca terminal pane.",
    params: terminalParams,
    required: requiredTerminal,
    needsApproval: true,
    async run(ctx, args) {
      const { targetArgs } = await terminalTarget(ctx, args);
      return (await execOrca(ctx, ["terminal", "close", ...targetArgs])).text;
    },
  },

  worktree_set: {
    description: "Update the specified Orca worktree's display name, parent, board status, or unread state.",
    params: {
      worktree: terminalParams.worktree,
      display_name: { type: "string", description: "Display name. An empty string restores its automatic name." },
      parent_worktree: { type: "string", description: "Explicit Orca worktree selector for the parent." },
      no_parent: { type: "boolean", description: "Detach the current parent. Use without parent_worktree." },
      status: { type: "string", description: "Orca board status ID, such as todo, in-progress, in-review, or completed." },
      unread: { type: "boolean", description: "True marks unread. False marks read." },
    },
    required: ["worktree"],
    async run(ctx, args) {
      const worktree = explicitTarget(args.worktree, "worktree");
      const { display_name, status, unread, parent_worktree, no_parent } = metadata.parse(args);
      if (parent_worktree !== undefined && no_parent) throw new Error("Choose either parent_worktree or no_parent.");
      const parent = parent_worktree === undefined ? undefined : explicitTarget(parent_worktree, "parent worktree");
      const flags: string[] = [];
      if (display_name !== undefined) flags.push(...orcaTextFlag("--display-name", display_name));
      if (status !== undefined) flags.push("--workspace-status", status);
      if (unread !== undefined) flags.push(unread ? "--unread" : "--read");
      if (no_parent) flags.push("--no-parent");
      if (!flags.length && parent === undefined) throw new Error("Provide at least one metadata field to update.");

      const target = await resolveWorktree(ctx, worktree);
      if (parent !== undefined) {
        const resolvedParent = await resolveWorktree(ctx, parent);
        flags.push("--parent-worktree", resolvedParent.selector);
        const environment = resolvedParent.environmentArgs[1];
        if (environment) flags.push("--parent-environment", environment);
      }
      return (await execOrca(ctx, ["worktree", "set", ...target.environmentArgs, "--worktree", target.selector, ...flags])).text;
    },
  },
};
