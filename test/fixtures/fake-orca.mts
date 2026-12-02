#!/usr/bin/env node
import { appendFileSync, existsSync } from "node:fs";

const args = process.argv.slice(2);
const log = process.env.AGENTIC_VOICE_RELAY_TEST_ORCA_LOG;
if (log) appendFileSync(log, JSON.stringify(args) + "\n");
const value = (flag: string) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
const reply = (result: object) => console.log(JSON.stringify({ ok: true, result, echo: args }));
const path = process.env.AGENTIC_VOICE_RELAY_TEST_EXPECT_WORKTREE || "/worktrees/chattable";
const worktree = `id:repo-chattable::${path}`;
const worktreeInfo = {
  id: worktree.slice(3), repoId: "repo-chattable", path, hostId: "local", displayName: "Chattable task",
  branch: "feature/task", address: { environment: "local", worktree },
  isUnread: process.env.AGENTIC_VOICE_RELAY_TEST_UNREAD === "1",
};
const terminal = {
  handle: "term_target", worktreeId: worktreeInfo.id, worktreePath: path, tabId: "tab1", leafId: "leaf1",
  title: "Agent terminal", connected: true, agentIdentity: "claude",
};
const otherTerminal = { ...terminal, handle: "term_second", tabId: "tab2", leafId: "leaf2", title: "Second agent terminal" };
const omittedHost = process.env.AGENTIC_VOICE_RELAY_TEST_OMITTED_HOST;
const hostScope = process.env.AGENTIC_VOICE_RELAY_TEST_NO_HOST_SCOPE === "1" ? undefined : {
  hostIds: omittedHost === "local" ? [] : ["local"],
  omittedHostIds: omittedHost ? [omittedHost] : [],
};
const voice = process.env.AGENTIC_VOICE_RELAY_TEST_TASKS === "1";
const chat = process.env.AGENTIC_VOICE_RELAY_TEST_CHAT === "1";
const outcome = chat
  ? { kind: "structured", handle: "chat_transport", sessionId: "chat-session" }
  : { kind: "terminal", handle: "term_target" };

if (args[0] === "repo" && args[1] === "list") {
  reply({ repos: [
    { id: "repo-chattable", path: process.env.AGENTIC_VOICE_RELAY_TEST_REPO || "/repos/chattable", displayName: "Chattable", kind: process.env.AGENTIC_VOICE_RELAY_TEST_REPO_KIND || "git" },
    { id: "repo-shared-a", path: "/repos/a/shared", displayName: "shared", kind: "git" },
    { id: "repo-shared-b", path: "/repos/b/shared", displayName: "shared", kind: "git" },
  ] });
} else if (args[0] === "worktree" && args[1] === "show") {
  const selector = value("--worktree");
  if (selector === "branch:shared") {
    console.log(JSON.stringify({ ok: false, error: { code: "worktree_ambiguous", message: "Worktree selector is ambiguous" } }));
    process.exitCode = 1;
  } else if (selector === "name:Chattable task" || selector === worktree) {
    reply({ worktree: worktreeInfo });
  } else if (voice && selector?.startsWith("id:repo-chattable::") && existsSync(selector.split("::")[1])) {
    reply({ worktree: { ...worktreeInfo, id: selector.slice(3), path: selector.split("::")[1], address: { environment: "local", worktree: selector } } });
  } else {
    console.log(JSON.stringify({ ok: false, error: { code: "worktree_not_found", message: "Worktree not found" } }));
    process.exitCode = 1;
  }
} else if (args[0] === "worktree" && args[1] === "list") {
  reply({ worktrees: [worktreeInfo], truncated: false });
} else if (args[0] === "worktree" && args[1] === "create") {
  const launch = value("--agent") ? { outcome } : undefined;
  reply({ worktree: worktreeInfo, launch });
} else if (args[0] === "agent" && args[1] === "installed") {
  reply({ agents: [{ id: "claude", default: process.env.AGENTIC_VOICE_RELAY_TEST_NO_DEFAULT !== "1" }, { id: "codex", default: false }] });
} else if (args[0] === "agent" && args[1] === "launch") {
  reply({ outcome });
} else if (args[0] === "terminal" && args[1] === "list") {
  if (process.env.AGENTIC_VOICE_RELAY_TEST_TERMINAL_LIST_UNAVAILABLE === "1") {
    console.log(JSON.stringify({ ok: false, error: { code: "runtime_unavailable", message: "Host unavailable" } }));
    process.exitCode = 1;
  } else if (voice) {
    const listed = process.env.AGENTIC_VOICE_RELAY_TEST_WRONG_TERMINAL_WORKTREE === "1"
      ? { ...terminal, worktreeId: "repo-shared-a::/worktrees/other" } : terminal;
    const terminals = process.env.AGENTIC_VOICE_RELAY_TEST_GONE === "1" ? [] : [listed];
    if (process.env.AGENTIC_VOICE_RELAY_TEST_SECOND_TERMINAL === "1") terminals.push(otherTerminal);
    reply({ terminals, truncated: false, hostScope });
  } else {
    reply({ terminals: [terminal, { handle: "term_duplicate" }, { handle: "term_duplicate" }], truncated: false });
  }
} else if (voice && args[0] === "terminal" && args[1] === "read") {
  reply({ terminal: { handle: value("--terminal"), status: "running", tail: value("--terminal") === otherTerminal.handle ? ["Second agent output"] : [
    "First line", "\u001b[32mRan checks\u001b[0m", "⠋ Working…", "All checks passed",
  ] } });
} else if (voice && args[0] === "terminal" && args[1] === "send") {
  const state = process.env.AGENTIC_VOICE_RELAY_TEST_SEND;
  const stages = state === "pending" ? ["input_accepted"] : ["input_accepted", "turn_started"];
  reply({ send: { accepted: state !== "refused", prompt: { stages: state === "refused" ? [] : stages } } });
} else if (args[0] === "terminal" && args[1] === "create") {
  reply({ terminal: { handle: "term_target" } });
} else if (voice && args[0] === "agent" && args[1] === "list") {
  if (process.env.AGENTIC_VOICE_RELAY_TEST_AGENT_LIST_UNAVAILABLE === "1") {
    console.log(JSON.stringify({ ok: false, error: { code: "runtime_unavailable", message: "Host unavailable" } }));
    process.exitCode = 1;
  } else {
    reply({ agents: process.env.AGENTIC_VOICE_RELAY_TEST_GONE === "1" ? [] : [{
      kind: chat ? "chat" : "terminal", worktreeId: worktreeInfo.id, paneKey: "tab1:leaf1",
      terminalHandle: chat ? undefined : terminal.handle, agent: "claude", repo: "Chattable",
      workspace: "Chattable task", state: process.env.AGENTIC_VOICE_RELAY_TEST_AGENT_STATE || "working",
      title: "Checking the change", orcaSessionId: "chat-session",
    }], truncated: false, hostScope });
  }
} else if (voice && args[0] === "agent" && args[1] === "read") {
  reply({
    orcaSessionId: process.env.AGENTIC_VOICE_RELAY_TEST_WRONG_TRANSCRIPT === "1" ? "different-chat" : "chat-session",
    state: "working", entries: [{ role: "assistant", text: "The chat is working." }],
  });
} else if (args[0] === "agent" && args[1] === "list") {
  console.log(JSON.stringify({ ok: true, error: null, result: { agents: [
    { repo: "Chattable", worktreeId: worktreeInfo.id, workspace: "main", state: "working", title: "Fix flaky benchmark runner" },
    { repo: "Chattable", worktreeId: worktreeInfo.id, workspace: "review", state: "waiting", title: "Set up MCP integrations" },
    { repo: "Chattable", worktreeId: worktreeInfo.id, workspace: "finished", state: "done", title: "Start landing page" },
  ] } }));
} else {
  console.log(JSON.stringify({ ok: true, echo: args }));
}
