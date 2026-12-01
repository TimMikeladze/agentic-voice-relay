#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

const args = process.argv.slice(2);
const [group, action] = args;
const option = (flag: string) => args[args.indexOf(flag) + 1];
const directory = process.env.BRIDGE_TEST_OPERATIONS_DIR!;
const commandFile = join(directory, "command");
const outputFile = join(directory, "output");
const mode = process.env.BRIDGE_TEST_OPERATIONS_MODE;
appendFileSync(join(directory, "calls"), JSON.stringify(args) + "\n");

function reply(result: object) {
  console.log(JSON.stringify({ ok: true, result }));
}

function fail(code: string, message: string) {
  console.log(JSON.stringify({ ok: false, error: { code, message } }));
  process.exit(1);
}

switch (`${group} ${action}`) {
  case "worktree show": {
    const selector = option("--worktree");
    if (selector === "branch:shared") fail("selector_ambiguous", "Ambiguous worktree");
    const addresses: Record<string, { environment: string; worktree: string }> = {
      "name:runner": { environment: "local", worktree: "id:repo::/checkout/runner" },
      "name:parent": { environment: "paired", worktree: "id:parent-repo::/checkout/parent" },
    };
    if (!addresses[selector]) fail("selector_not_found", "Worktree not found");
    reply({ worktree: { address: addresses[selector] } });
    break;
  }
  case "terminal list":
    reply({ terminals: [
      { handle: "term_shell", writable: true, connected: true },
      { handle: "term_agent", agentIdentity: "example-agent", writable: true, connected: true },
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
    fail("timeout", "Timed out waiting for the terminal");
    break;
  }
  case "terminal switch":
    reply({ focus: { handle: option("--terminal"), navigated: mode !== "no-window" } });
    break;
  case "terminal close":
    reply({ close: { handle: option("--terminal"), ptyKilled: true, ...(args.includes("--tab") ? { closeMode: "tab" } : {}) } });
    break;
  case "worktree set":
    reply({ worktree: { selector: option("--worktree") } });
    break;
  default:
    fail("unknown_command", `Unexpected command ${group} ${action}`);
}
