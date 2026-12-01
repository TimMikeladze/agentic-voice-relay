// Self-test. `node test.mjs` uses a fake orca; `node test.mjs --live` uses the real one (read-only calls only).
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const live = process.argv.includes("--live");
const env = { ...process.env };
if (!live) env.ORCA_BIN = join(HERE, "test", "fake-orca.mjs");

const srv = spawn(process.execPath, [join(HERE, "server.mjs")], { env, stdio: ["pipe", "pipe", "inherit"] });
let buf = "", nextId = 1;
const waiting = new Map();
srv.stdout.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    const msg = JSON.parse(line);
    waiting.get(msg.id)?.(msg); waiting.delete(msg.id);
  }
});
const rpc = (method, params) => new Promise((res) => {
  const id = nextId++; waiting.set(id, res);
  srv.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
});
const call = async (name, args = {}) => (await rpc("tools/call", { name, arguments: args })).result.content[0].text;

let failed = 0;
const check = (label, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`); if (!cond) failed++; };

const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
check("initialize", init.result?.serverInfo?.name === "agent-bridge");
srv.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

const names = (await rpc("tools/list")).result.tools.map((t) => t.name);
check("tools/list has orca_status", names.includes("orca_status"), `(${names.length} tools)`);
check("template adapter not loaded", !names.some((n) => n.startsWith("myapp_")));

const status = await call("orca_status");
console.log("\n--- orca_status ---\n" + status + "\n-------------------");
check("status returns text", status.length > 0 && !status.startsWith("Command"));

if (!live) {
  check("status hides done agents", !status.includes("rekcod"));
  const all = await call("orca_status", { include_done: true });
  check("include_done shows them", all.includes("rekcod"));
  const start = await call("orca_start_task", { project: "chattable", prompt: "run the tests; then fix lint" });
  check("start_task passes prompt as one argument", start.includes('"--prompt","run the tests; then fix lint"'), start);
  const missing = await call("orca_send", { terminal: "t1" });
  check("missing argument rejected", missing.includes("Missing required argument: text"));
}

srv.kill();
console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
