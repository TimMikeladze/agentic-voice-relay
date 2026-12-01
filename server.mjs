#!/usr/bin/env node
// agent-bridge: a tiny, dependency-free MCP (stdio) server that lets Claude
// drive coding-agent apps on this Mac through their own CLIs instead of
// screenshots and clicks.
//
// Each app is an adapter in ./adapters/*.mjs. An adapter lists "actions";
// every action becomes one MCP tool named <adapter>_<action>.
// Commands run with execFile (no shell), so arguments are never interpreted.

import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { homedir } from "node:os";
import { createInterface } from "node:readline";

const HERE = dirname(fileURLToPath(import.meta.url));
const ADAPTER_DIR = process.env.AGENT_BRIDGE_ADAPTERS || join(HERE, "adapters");
const MAX_OUTPUT = Number(process.env.AGENT_BRIDGE_MAX_OUTPUT || 20000);
const DEFAULT_TIMEOUT_MS = 60000;

// ---------- binary resolution ----------
// The desktop app starts MCP servers with a minimal PATH, so look in the
// usual places and finally ask the user's login shell.
const binCache = new Map();
function resolveBin(name, envVar) {
  if (envVar && process.env[envVar]) return Promise.resolve(process.env[envVar]);
  if (binCache.has(name)) return Promise.resolve(binCache.get(name));
  const home = homedir();
  const candidates = [
    `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, `/usr/bin/${name}`,
    `${home}/.local/bin/${name}`, `${home}/bin/${name}`, `${home}/.${name}/bin/${name}`,
    `${home}/.bun/bin/${name}`, `${home}/.cargo/bin/${name}`,
  ];
  const hit = candidates.find((p) => existsSync(p));
  if (hit) { binCache.set(name, hit); return Promise.resolve(hit); }
  const shell = process.env.SHELL || "/bin/zsh";
  return new Promise((resolve) => {
    execFile(shell, ["-lic", `command -v ${name.replace(/[^\w.-]/g, "")}`], { timeout: 10000 }, (err, out) => {
      const line = String(out || "").trim().split("\n").pop();
      const found = !err && line && line.startsWith("/") ? line : name;
      binCache.set(name, found);
      resolve(found);
    });
  });
}

// ---------- running commands ----------
function run(bin, args, { cwd, timeoutMs } = {}) {
  return new Promise((resolve) => {
    execFile(bin, args, {
      cwd, timeout: timeoutMs || DEFAULT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
    }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err ? (err.code ?? 1) : 0,
        timedOut: Boolean(err && err.killed),
        stdout: String(stdout || ""),
        stderr: String(stderr || ""),
      });
    });
  });
}

const clip = (s) => (s.length > MAX_OUTPUT ? s.slice(0, MAX_OUTPUT) + `\n…[truncated ${s.length - MAX_OUTPUT} chars]` : s);

// ---------- adapters ----------
const tools = new Map(); // toolName -> { adapter, action }

async function loadAdapters() {
  const files = (await readdir(ADAPTER_DIR)).filter((f) => f.endsWith(".mjs") && !f.startsWith("_"));
  for (const f of files) {
    try {
      const mod = await import(pathToFileURL(join(ADAPTER_DIR, f)).href);
      const adapter = mod.default;
      for (const [actionName, action] of Object.entries(adapter.actions)) {
        tools.set(`${adapter.name}_${actionName}`, { adapter, action, actionName });
      }
    } catch (e) {
      process.stderr.write(`agent-bridge: failed to load adapter ${f}: ${e.message}\n`);
    }
  }
}

function toolSchema(name, { adapter, action }) {
  const properties = { ...(action.params || {}) };
  const required = [...(action.required || [])];
  if (action.needsApproval) {
    properties.confirmed = {
      type: "boolean",
      description: "Set true only after the user has explicitly approved this exact step.",
    };
    required.push("confirmed");
  }
  const tag = action.readOnly ? "[read-only] " : action.needsApproval ? "[needs user approval] " : "";
  return {
    name,
    description: `${tag}${adapter.label || adapter.name}: ${action.description}`,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
    annotations: { readOnlyHint: Boolean(action.readOnly), destructiveHint: Boolean(action.needsApproval) },
  };
}

async function callTool(name, args = {}) {
  if (name === "bridge_adapters") {
    const list = [...new Set([...tools.values()].map((t) => t.adapter))].map((a) => ({
      adapter: a.name, label: a.label, bin: a.bin,
      actions: Object.keys(a.actions),
    }));
    return JSON.stringify(list, null, 2);
  }
  const entry = tools.get(name);
  if (!entry) throw new Error(`Unknown tool ${name}`);
  const { adapter, action } = entry;
  if (action.needsApproval && args.confirmed !== true) {
    return "Not run: this step needs the user's explicit approval. Ask them, then call again with confirmed: true.";
  }
  for (const r of action.required || []) {
    if (args[r] === undefined || args[r] === "") throw new Error(`Missing required argument: ${r}`);
  }
  if (action.run) {
    // Multi-step actions: the adapter gets exec(binName, argv, opts) -> {ok, code, stdout, stderr}.
    const ctx = {
      exec: async (binName, argv, opts = {}) =>
        run(await resolveBin(binName, binName === adapter.bin ? adapter.binEnv : undefined), argv.map(String), opts),
      which: (binName) => resolveBin(binName, binName === adapter.bin ? adapter.binEnv : undefined),
    };
    return clip(String(await action.run(ctx, args)));
  }
  const bin = await resolveBin(adapter.bin, adapter.binEnv);
  const argv = action.args(args).filter((a) => a !== undefined && a !== null).map(String);
  const cwd = action.cwd ? action.cwd(args) : undefined;
  const res = await run(bin, argv, { cwd, timeoutMs: action.timeoutMs });
  if (!res.ok) {
    const why = res.timedOut ? "timed out" : `exited ${res.code}`;
    return clip(`Command ${why}: ${adapter.bin} ${argv.join(" ")}\n${res.stderr || res.stdout}`);
  }
  if (action.format) {
    try { return clip(action.format(res.stdout, args)); }
    catch (e) { return clip(`(formatter failed: ${e.message})\n${res.stdout}`); }
  }
  return clip(res.stdout || res.stderr || "(no output)");
}

// ---------- MCP over stdio (newline-delimited JSON-RPC) ----------
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

async function handle(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  try {
    switch (method) {
      case "initialize":
        return reply(id, {
          protocolVersion: params?.protocolVersion || "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "agent-bridge", version: "0.1.0" },
          instructions:
            "Drive coding-agent apps on this Mac through their CLIs. Prefer these tools over computer use. " +
            "Start with <app>_status. Tools tagged [needs user approval] require a spoken/typed yes first.",
        });
      case "ping":
        return reply(id, {});
      case "tools/list":
        return reply(id, {
          tools: [
            { name: "bridge_adapters", description: "[read-only] List the agent apps this bridge can drive and their actions.",
              inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
            ...[...tools.entries()].map(([n, t]) => toolSchema(n, t)),
          ],
        });
      case "tools/call": {
        const text = await callTool(params.name, params.arguments || {});
        return reply(id, { content: [{ type: "text", text }] });
      }
      default:
        if (isRequest) return fail(id, -32601, `Method not found: ${method}`);
    }
  } catch (e) {
    if (method === "tools/call") return reply(id, { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true });
    if (isRequest) fail(id, -32603, e.message);
  }
}

await loadAdapters();
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return fail(null, -32700, "Parse error"); }
  if (Array.isArray(msg)) msg.forEach(handle); else handle(msg);
});
