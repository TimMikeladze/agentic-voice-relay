// Starts the built server against a config file and reports what Claude Desktop would get.
// Usage: node dist/check-config.js [path]. Defaults to the same path the server reads.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { bridgeConfigPath, readBridgeConfig } from "./config.js";

const server = fileURLToPath(new URL("./server.js", import.meta.url));
const path = bridgeConfigPath(process.argv[2]);
const input = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
  { jsonrpc: "2.0", id: 2, method: "tools/list" },
].map((request) => JSON.stringify(request)).join("\n") + "\n";
const result = spawnSync(process.execPath, [server], {
  env: { ...process.env, AGENT_BRIDGE_CONFIG: path },
  input,
  encoding: "utf8",
  timeout: 30_000,
});
const replies = result.stdout.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as {
  id: number; result?: { tools?: { name: string }[] };
});
const tools = replies.find((reply) => reply.id === 2)?.result?.tools;
if (result.status !== 0 || !tools) {
  console.error(`Config check failed for ${path}\n${result.stderr.trim() || result.error?.message || "No tool list returned."}`);
  process.exit(1);
}
const commands = Object.keys(readBridgeConfig(path).config.commands ?? {});
console.log(`Config OK: ${path}`);
console.log(`Tools: ${tools.length}`);
console.log(`Commands: ${commands.length ? commands.join(", ") : "none"}`);
