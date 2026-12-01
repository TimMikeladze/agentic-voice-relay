// Tests the tmux-backed adapters (claude, codex, term) with a fake agent. Needs tmux.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const HERE = dirname(fileURLToPath(import.meta.url));
(await import("node:fs")).mkdirSync(join(HERE, "projects", "chattable"), { recursive: true });
const ROOT = join(HERE, "..");
const fake = join(HERE, "bin", "fake-agent");
const env = { ...process.env, CLAUDE_BIN: fake, CODEX_BIN: fake, ORCA_BIN: join(HERE, "fake-orca.mjs"),
  AGENT_BRIDGE_PROJECTS_ROOT: join(HERE, "projects"), TMUX_TMPDIR: (await import("node:fs")).mkdtempSync("/tmp/ab-test-") };
const srv = spawn(process.execPath, [join(ROOT, "server.mjs")], { env, stdio: ["pipe", "pipe", "inherit"] });
let buf = "", id = 1; const w = new Map();
srv.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); w.get(m.id)?.(m); } });
const rpc = (method, params) => new Promise((r) => { const n = id++; w.set(n, r); srv.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"); });
const call = async (name, args = {}) => (await rpc("tools/call", { name, arguments: args })).result.content[0].text;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0; const check = (l, c, d = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${l}${c ? "" : "  " + d}`); if (!c) failed++; };

await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
const names = (await rpc("tools/list")).result.tools.map((t) => t.name);
for (const n of ["claude_start_task", "claude_ask", "codex_start_task", "codex_ask", "term_status", "term_start", "orca_status"]) check(`tool ${n}`, names.includes(n));

check("claude_ask", (await call("claude_ask", { project: "chattable", prompt: "what is this?" })).includes("answer to: what is this? (cwd chattable)"));
check("codex_ask", (await call("codex_ask", { project: "chattable", prompt: "summarize" })).includes("final: summarize"));

const injected = "run tests; touch /tmp/ab-pwned $(id)";
const started = await call("claude_start_task", { project: "chattable", prompt: injected });
check("claude_start_task", started.includes("ab-claude-chattable"), started);
await call("codex_start_task", { project: "chattable", prompt: "fix lint", name: "lint" });
await sleep(600);

let st = await call("term_status");
console.log("\n--- term_status ---\n" + st + "\n-------------------");
check("status sees both sessions", st.includes("claude-chattable") && st.includes("codex-lint"), st);
check("waiting state detected", st.includes("waiting on you"), st);
check("claude_status only shows claude", !(await call("claude_status")).includes("codex"));

const peek = await call("claude_peek", { session: "chattable" });
check("prompt passed verbatim, not run by a shell", peek.includes(injected), peek);
const { existsSync } = await import("node:fs");
check("no injection side effect", !existsSync("/tmp/ab-pwned"));

await call("claude_send", { session: "chattable", text: "y" });
await sleep(400);
st = await call("claude_status");
check("send reached agent, now running", st.includes("running") && st.includes("working on it"), st);

check("duplicate start refused", (await call("claude_start_task", { project: "chattable", prompt: "x" })).includes("already exists"));
check("stop needs approval", (await call("codex_stop", { session: "lint" })).startsWith("Not run"));
check("stop with confirmed", (await call("codex_stop", { session: "lint", confirmed: true })).includes("Stopped"));
check("unknown project rejected", (await call("claude_start_task", { project: "nope", prompt: "x" })).includes("No project folder"));

await call("claude_stop", { session: "chattable", confirmed: true });
srv.kill();
console.log(failed ? `\n${failed} failed` : "\nAll agent checks passed");
process.exit(failed ? 1 : 0);
