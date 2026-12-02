import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, exchange, listTools, rpc, server } from "./bridge-client.js";

test("invalid JSON-RPC messages keep the server available for a later request", () => {
  const messages = [
    null,
    [],
    { jsonrpc: "2.0", id: null, method: "ping" },
    { jsonrpc: "1.0", id: 1, method: "ping" },
    { jsonrpc: "2.0", id: 0, method: "ping" },
  ];
  const run = spawnSync("node", [server], {
    input: messages.map((message) => JSON.stringify(message)).join("\n") + "\n",
    encoding: "utf8",
  });
  expect(run.status).toBe(0);
  const replies = run.stdout.trim().split("\n").map((line) => JSON.parse(line));
  expect(replies.slice(0, 4)).toEqual(Array(4).fill({
    jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" },
  }));
  expect(replies.at(-1)).toEqual({ jsonrpc: "2.0", id: 0, result: {} });
});

test("ignores method notifications and rejects invalid tool call envelopes", async () => {
  const messages = [
    { jsonrpc: "2.0", method: "tools/call", params: { name: "bridge_adapters" } },
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "bridge_adapters", arguments: [] } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "does_not_exist" } },
  ];
  const replies = await exchange(messages.map((message) => JSON.stringify(message)).join("\n"));
  expect(replies).toHaveLength(2);
  expect(replies.map(({ id, error }) => [id, error?.code])).toEqual([[1, -32602], [2, -32602]]);
});

test("validates tool argument types and rejects undeclared fields", async () => {
  expect(await call("term_start", { project: "/", command: [123] })).toContain("Argument command must be an array of string");
  expect(await call("bridge_adapters", { extra: true })).toContain("Unknown argument: extra");
});

test("negotiates a supported protocol version", async () => {
  const [reply] = await exchange<{ protocolVersion: string }>(JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2099-01-01" },
  }));
  expect(reply.result?.protocolVersion).toBe("2025-06-18");
});

test("keeps the first adapter registration and reports a failed CLI as an error", async () => {
  const directory = mkdtempSync(join(tmpdir(), "ab-review-adapter-"));
  try {
    const env = { AGENTIC_VOICE_RELAY_ADAPTERS: directory };
    const adapter = (code: number) => `export default {
      name: "review", bin: "node",
      actions: { check: { description: "Check the result", args: () => ["-e", "process.exit(${code})"] } },
    };`;
    writeFileSync(join(directory, "a.mjs"), adapter(2));
    writeFileSync(join(directory, "b.mjs"), adapter(0));
    const { tools } = await listTools(env);
    expect(tools.filter(({ name }) => name === "review_check")).toHaveLength(1);
    const result = await rpc<{ isError?: boolean; content: {text: string}[] }>(
      "tools/call", { name: "review_check" }, env,
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("exited 2");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
