#!/usr/bin/env node
// agent-bridge: a local MCP (stdio) server that lets Claude
// drive coding-agent apps on this Mac through their own CLIs instead of
// screenshots and clicks.
//
// Each app is an adapter in ./adapters/*.ts. An adapter lists "actions";
// every action becomes one MCP tool named <adapter>_<action>.
// The bridge passes CLI arguments directly to execFile.

import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { getBridgeConfig, resolveBinaryPath } from "./config.js";
import { checkIn, listVoiceTasks } from "./task-tools.js";
import { serializeAdapterInventory, type AdapterInventory } from "./state.js";
import type { Action, Adapter, AdapterContext, CommandOptions, CommandResult, ToolArguments } from "./adapters/_types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const config = getBridgeConfig();
const ADAPTER_DIR = config.adaptersDir ?? join(HERE, "adapters");
const MAX_OUTPUT = config.maxOutput;
const DEFAULT_TIMEOUT_MS = 60000;

// ---------- binary resolution ----------
// The desktop app starts MCP servers with a minimal PATH, so look in the
// usual places and finally ask the user's login shell.
const binCache = new Map<string, string>();
async function resolveBin(name: string, envVar?: string): Promise<string> {
  const override = envVar && process.env[envVar];
  if (override?.trim()) return resolveBinaryPath(override, process.cwd());
  if (Object.hasOwn(config.binaries, name)) return config.binaries[name];
  const cached = binCache.get(name);
  if (cached) return cached;
  const home = homedir();
  const candidates = [
    `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, `/usr/bin/${name}`,
    `${home}/.local/bin/${name}`, `${home}/bin/${name}`, `${home}/.${name}/bin/${name}`,
    `${home}/.bun/bin/${name}`, `${home}/.cargo/bin/${name}`,
  ];
  const hit = candidates.find((p) => existsSync(p));
  if (hit) { binCache.set(name, hit); return hit; }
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
function run(bin: string, args: readonly string[], { cwd, timeoutMs, env }: CommandOptions = {}): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(bin, args, {
      cwd, timeout: timeoutMs || DEFAULT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, ...env, NO_COLOR: "1", FORCE_COLOR: "0" },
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

const clip = (s: string) => (s.length > MAX_OUTPUT ? s.slice(0, MAX_OUTPUT) + `\n…[truncated ${s.length - MAX_OUTPUT} chars]` : s);

// ---------- adapters ----------
interface ToolEntry {
  adapter: Adapter;
  action: Action;
}

const tools = new Map<string, ToolEntry>();

const bridgeAdapter: Adapter = {
  name: "bridge", label: "Agent Bridge", bin: "",
  actions: {
    tasks: {
      readOnly: true,
      description: "List voice-started tasks with the current session state and title.",
      run: listVoiceTasks,
    },
    check_in: {
      readOnly: true,
      description: "Get the live state and recent output for a project, task name, or task ID.",
      params: {
        target: { type: "string", description: "Explicit project name, task name, or task ID." },
        lines: { type: "integer", description: "Number of recent lines. Defaults to 60." },
      },
      required: ["target"],
      run: (ctx, args) => checkIn(ctx, args.target, args.lines),
    },
  },
};

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

async function loadAdapters() {
  const files = (await readdir(ADAPTER_DIR)).filter((f) => !f.startsWith("_") && (f.endsWith(".js") || f.endsWith(".mjs")));
  for (const f of files) {
    try {
      const { default: adapter } = await import(pathToFileURL(join(ADAPTER_DIR, f)).href) as { default: Adapter };
      for (const [actionName, action] of Object.entries(adapter.actions)) {
        tools.set(`${adapter.name}_${actionName}`, { adapter, action });
      }
    } catch (e) {
      process.stderr.write(`agent-bridge: failed to load adapter ${f}: ${errorMessage(e)}\n`);
    }
  }
}

function toolSchema(name: string, { adapter, action }: ToolEntry) {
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

async function callTool(name: string, args: ToolArguments = {}) {
  if (name === "bridge_adapters") {
    const list: AdapterInventory = [...new Set([...tools.values()].map((t) => t.adapter))].map((a) => ({
      adapter: a.name, label: a.label, bin: a.bin,
      actions: Object.keys(a.actions),
    }));
    return serializeAdapterInventory(list);
  }
  const entry = Object.hasOwn(bridgeAdapter.actions, name)
    ? { adapter: bridgeAdapter, action: bridgeAdapter.actions[name] }
    : tools.get(name);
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
    const ctx: AdapterContext = {
      exec: async (binName, argv, opts = {}) =>
        run(await resolveBin(binName, binName === adapter.bin ? adapter.binEnv : undefined), argv.map(String), opts),
      which: (binName) => resolveBin(binName, binName === adapter.bin ? adapter.binEnv : undefined),
    };
    const output = String(await action.run(ctx, args));
    return adapter === bridgeAdapter ? output : clip(output);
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
    catch (e) { return clip(`(formatter failed: ${errorMessage(e)})\n${res.stdout}`); }
  }
  return clip(res.stdout || res.stderr || "(no output)");
}

// ---------- MCP over stdio (newline-delimited JSON-RPC) ----------
type RequestId = number | string | null;

interface Request {
  id?: RequestId;
  method: string;
  params?: {
    protocolVersion?: string;
    name?: string;
    arguments?: ToolArguments;
  };
}

const send = (msg: object) => process.stdout.write(JSON.stringify(msg) + "\n");
const reply = (id: RequestId | undefined, result: object) => send({ jsonrpc: "2.0", id, result });
const fail = (id: RequestId, code: number, message: string) => send({ jsonrpc: "2.0", id, error: { code, message } });

async function handle(msg: Request) {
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
            "Use tasks to list voice-started work and check_in for a specific project or task. Tools tagged [needs user approval] require a spoken/typed yes first. " +
            "When a user names an agent for an Orca task, pass its ID as agent in orca_start_task and keep the task prompt unchanged. " +
            "Omit agent when the user leaves the choice to the bridge. " +
            "Use orca_create_worktree, orca_new_terminal, and orca_read_terminal for direct Orca operations. " +
            "Identify the requested project or worktree before calling these tools. Ask the user if the target is unclear.",
        });
      case "ping":
        return reply(id, {});
      case "tools/list":
        return reply(id, {
          tools: [
            { name: "bridge_adapters", description: "[read-only] List the agent apps this bridge can drive and their actions as YAML.",
              inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
            ...Object.entries(bridgeAdapter.actions).map(([name, action]) => toolSchema(name, { adapter: bridgeAdapter, action })),
            ...[...tools.entries()].map(([n, t]) => toolSchema(n, t)),
          ],
        });
      case "tools/call": {
        const text = await callTool(params?.name || "", params?.arguments || {});
        return reply(id, { content: [{ type: "text", text }] });
      }
      default:
        if (isRequest) return fail(id, -32601, `Method not found: ${method}`);
    }
  } catch (e) {
    if (method === "tools/call") return reply(id, { content: [{ type: "text", text: clip(`Error: ${errorMessage(e)}`) }], isError: true });
    if (isRequest) fail(id, -32603, errorMessage(e));
  }
}

await loadAdapters();
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg: Request | Request[];
  try { msg = JSON.parse(line); } catch { return fail(null, -32700, "Parse error"); }
  if (Array.isArray(msg)) msg.forEach(handle); else handle(msg);
});
