#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

const args = process.argv.slice(2);
const [group, action] = args;
const option = (flag: string) => {
  const assignment = args.find((arg) => arg.startsWith(`${flag}=`));
  if (assignment) return assignment.slice(flag.length + 1);
  const index = args.indexOf(flag);
  const value = index === -1 ? undefined : args[index + 1];
  if (value === undefined || value.startsWith("--")) fail("invalid_argument", `${flag} requires a value`);
  return value;
};
const directory = process.env.BRIDGE_TEST_OPERATIONS_DIR!;
const commandFile = join(directory, "command");
const outputFile = join(directory, "output");
const mode = process.env.BRIDGE_TEST_OPERATIONS_MODE;
const remoteRepo = mode === "remote-default" || mode === "remote-default-unavailable";
const worktreeInfo = {
  id: "repo::/checkout/runner", repoId: "repo", path: "/checkout/runner", displayName: "Runner", isUnread: mode === "unread",
};
appendFileSync(join(directory, "calls"), JSON.stringify(args) + "\n");

function reply(result: object) {
  console.log(JSON.stringify({ ok: true, result }));
}

function fail(code: string, message: string): never {
  console.log(JSON.stringify({ ok: false, error: { code, message } }));
  process.exit(1);
}

switch (`${group} ${action}`) {
  case "repo list":
    reply({ repos: [{
      id: "repo", path: "/checkout", displayName: "Runner Project", kind: "git",
      ...(remoteRepo ? { hostId: "ssh:example", connectionId: "example" } : {}),
    }] });
    break;
  case "worktree show": {
    const selector = option("--worktree");
    if (selector === "branch:shared") fail("selector_ambiguous", "Ambiguous worktree");
    if (selector === "id:repo::/checkout" && mode === "remote-default") {
      reply({ worktree: {
        id: "repo::/checkout", repoId: "repo", path: "/checkout", hostId: "ssh:example",
        address: { environment: "local", worktree: "id:repo::/checkout" },
      } });
      break;
    }
    const addresses: Record<string, { environment: string; worktree: string }> = {
      "name:runner": { environment: "local", worktree: "id:repo::/checkout/runner" },
      "name:parent": { environment: "paired", worktree: "id:parent-repo::/checkout/parent" },
    };
    if (!addresses[selector]) fail("selector_not_found", "Worktree not found");
    reply({ worktree: { ...worktreeInfo, address: addresses[selector] } });
    break;
  }
  case "worktree list":
    reply({ worktrees: [worktreeInfo], truncated: false });
    break;
  case "terminal list":
    reply({ terminals: [
      { handle: "term_shell", writable: true, connected: true },
      {
        handle: "term_agent", agentIdentity: "example-agent", writable: true, connected: true,
        worktreeId: mode === "wrong-membership" ? "repo::/checkout/another" : worktreeInfo.id,
      },
    ] });
    break;
  case "terminal read": {
    const previous = ["earlier command", "earlier output"];
    const output = existsSync(outputFile) ? JSON.parse(readFileSync(outputFile, "utf8")) as string[] : [];
    const cursor = args.includes("--cursor") ? Number(option("--cursor")) : undefined;
    const latestCursor = String(previous.length + output.length);
    const tail = cursor === undefined ? previous.slice(-1) : [...previous, ...output].slice(cursor);
    const page = tail.slice(0, mode === "page" ? 2 : tail.length);
    reply({ terminal: {
      handle: "term_shell", status: "running", tail: page, truncated: false,
      limited: page.length < tail.length, latestCursor,
      nextCursor: cursor === undefined ? latestCursor : String(cursor + page.length), source: "stream",
    } });
    break;
  }
  case "terminal send":
    if (args.includes("--wait-submit")) {
      const text = option("--text");
      const handle = option("--terminal");
      if (mode === "refused-send") {
        reply({ send: { handle, accepted: false, refusedReason: "Terminal is closed" } });
        process.exitCode = 1;
      } else {
        reply({ send: { handle, accepted: true, prompt: { stages: ["input_accepted", "turn_started"] } }, text });
      }
      break;
    }
    writeFileSync(commandFile, option("--text"));
    reply({ send: { handle: "term_shell", accepted: true } });
    break;
  case "terminal wait": {
    if (mode === "wait-error") fail("terminal_handle_stale", "Terminal handle is stale");
    const timeoutMs = Number(option("--timeout-ms"));
    if (mode === "never-completes" || mode === "finish-at-deadline") {
      await setTimeout(timeoutMs);
    }
    const complete = mode !== "never-completes" && (mode !== "finish-at-deadline" || timeoutMs > 1);
    if (complete && !existsSync(outputFile)) {
      const command = readFileSync(commandFile, "utf8");
      const output = execFileSync("sh", ["-c", `${command} 2>&1`], { encoding: "utf8" });
      writeFileSync(outputFile, JSON.stringify([`shell prompt $ ${command}`, ...output.split("\n").slice(0, -1), "shell prompt $"]));
    }
    if (mode === "legacy-timeout") fail("timeout", "Timed out waiting for the terminal");
    reply({ wait: { handle: option("--terminal"), condition: "exit", satisfied: false, status: "running" } });
    process.exitCode = 1;
    break;
  }
  case "terminal switch":
    reply({ focus: { handle: option("--terminal"), navigated: mode !== "no-window" } });
    break;
  case "terminal close":
    reply({ close: { handle: option("--terminal"), ptyKilled: true, ...(args.includes("--tab") ? { closeMode: "tab" } : {}) } });
    break;
  case "terminal create":
    reply({ terminal: { handle: "term_shell", title: option("--title"), command: option("--command") } });
    break;
  case "agent list":
    reply({ agents: [], truncated: false });
    break;
  case "agent installed":
    reply({ agents: [{
      id: args.includes("id:repo::/checkout") ? "remote-agent" : "example-agent", default: mode !== "no-default",
    }] });
    break;
  case "agent launch":
  case "worktree create": {
    const prompt = option("--prompt");
    const launch = {
      worktreeId: "repo::/checkout/runner", outcome: { kind: "terminal", handle: "term_agent" },
      prompt: { outcome: mode === "prompt-unconfirmed" ? "unconfirmed" : "handed-to-terminal" },
    };
    reply(action === "launch" ? { ...launch, received: prompt } : { launch, received: prompt });
    break;
  }
  case "worktree set":
    reply({ worktree: { selector: option("--worktree") } });
    break;
  default:
    fail("unknown_command", `Unexpected command ${group} ${action}`);
}
