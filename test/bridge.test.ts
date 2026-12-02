import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { call, exchange, executableFixture, listTools, rpc } from "./bridge-client.js";

let directory: string;
let env: NodeJS.ProcessEnv;

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "ab-orca-"));
  env = { ORCA_BIN: executableFixture("fake-orca", directory), AGENTIC_VOICE_RELAY_DEFAULT_AGENT: undefined, AGENTIC_VOICE_RELAY_HOME: directory };
});
afterAll(() => {
  if (directory) rmSync(directory, { recursive: true, force: true });
});

test("initializes the MCP server with instructions for a per-request agent", async () => {
  const result = await rpc<{ serverInfo: { name: string }; instructions: string; protocolVersion: string }>(
    "initialize", { protocolVersion: "2025-06-18" }, env,
  );
  expect(result.serverInfo.name).toBe("agentic-voice-relay");
  expect(result.protocolVersion).toBe("2025-06-18");
  expect(result.instructions).toContain("orca_start_task");
  expect(result.instructions).toContain("agent");
});

test("lists the adapters and publishes the configured Orca agent default", async () => {
  const { tools } = await listTools({ ...env, AGENTIC_VOICE_RELAY_DEFAULT_AGENT: "claude" });
  const names = tools.map(({ name }) => name);
  expect(names).toEqual(expect.arrayContaining([
    "bridge_adapters", "tasks", "check_in", "orca_status", "claude_start_task", "claude_ask", "codex_start_task",
    "codex_ask", "term_status", "term_start",
  ]));
  expect(names).not.toContain("myapp_status");
  const start = tools.find(({ name }) => name === "orca_start_task");
  expect(start?.inputSchema.properties.agent?.default).toBe("claude");
});

test("still loads external .mjs adapters from a custom directory", async () => {
  const adapters = join(directory, "adapters");
  mkdirSync(adapters);
  executableFixture("legacy-adapter", adapters);
  expect(await call("legacy_ping", {}, { ...env, AGENTIC_VOICE_RELAY_ADAPTERS: adapters })).toBe("pong");
});

test("returns a JSON-RPC parse error for a malformed line", async () => {
  expect(await exchange("{", env)).toEqual([{
    jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" },
  }]);
});

test("filters finished Orca agents unless requested", async () => {
  const active = await call("orca_status", { project: "Chattable" }, env);
  expect(active).toContain("Chattable / main");
  expect(active).not.toContain("finished — done");
  expect(await call("orca_status", { project: "Chattable", include_done: true }, env)).toContain("finished — done");
});

test("uses Orca's installed default and passes the prompt as one argument", async () => {
  const prompt = "add dark mode; then update the docs";
  const result = await call("orca_start_task", { project: "chattable", prompt }, env);
  expect(JSON.parse(result).echo).toEqual([
    "worktree", "create", "--repo", "id:repo-chattable", "--name", "add-dark-mode-then-update-the-docs",
    "--no-parent", "--agent", "claude", "--prompt", prompt, "--json",
  ]);
});

test("an explicit Orca agent overrides configuration for only that request", async () => {
  const settings = { ...env, AGENTIC_VOICE_RELAY_DEFAULT_AGENT: "claude" };
  const params = {
    jsonrpc: "2.0",
    method: "tools/call",
    params: { name: "orca_start_task", arguments: { project: "chattable", prompt: "add dark mode" } },
  };
  const explicit = {
    ...params,
    id: 1,
    params: { ...params.params, arguments: { ...params.params.arguments, agent: "codex" } },
  };
  const replies = await exchange<{ content: { text: string }[] }>(
    [explicit, { ...params, id: 2 }].map((request) => JSON.stringify(request)).join("\n"),
    settings,
  );
  for (const [id, agent] of [[1, "codex"], [2, "claude"]] as const) {
    const text = replies.find((reply) => reply.id === id)?.result?.content[0].text;
    expect(text).toBeDefined();
    expect(JSON.parse(text!).echo).toEqual([
      "worktree", "create", "--repo", "id:repo-chattable", "--name", "add-dark-mode",
      "--no-parent", "--agent", agent, "--prompt", "add dark mode", "--json",
    ]);
  }
});

test("rejects a missing required tool argument", async () => {
  expect(await call("orca_send", { terminal: "t1" }, env)).toContain("Missing required argument: text");
});
