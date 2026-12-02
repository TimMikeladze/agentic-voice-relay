#!/usr/bin/env node
// agentic-voice-relay: a local MCP (stdio) server that lets Claude
// drive coding-agent apps on this Mac through their own CLIs instead of
// screenshots and clicks.
//
// Each app is an adapter in ./adapters/*.ts. An adapter lists "actions";
// every action becomes one MCP tool named <adapter>_<action>.
// The bridge passes CLI arguments directly to execFile.

import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import * as z from "zod";
import { getBridgeConfig, placeholders, resolveBinaryPath, type CommandConfig } from "./config.js";
import { checkIn, listVoiceTasks } from "./task-tools.js";
import { serializeAdapterInventory, type AdapterInventory } from "./state.js";
import type { Action, Adapter, AdapterContext, CommandOptions, CommandResult, ParameterSchema, ToolArguments } from "./adapters/_types.js";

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
  const configured = override?.trim() ? resolveBinaryPath(override, process.cwd())
    : Object.hasOwn(config.binaries, name) ? config.binaries[name] : name;
  if (configured.includes("/")) return configured;
  const cached = binCache.get(configured);
  if (cached) return cached;

  const home = homedir();
  const directories = new Set([
    ...(process.env.PATH?.split(delimiter) ?? []),
    "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin",
    `${home}/.local/bin`, `${home}/bin`, `${home}/.${configured}/bin`,
    `${home}/.bun/bin`, `${home}/.cargo/bin`,
  ]);
  for (const directory of directories) {
    const candidate = resolve(directory, configured);
    try {
      accessSync(candidate, constants.X_OK);
      if (!statSync(candidate).isFile()) continue;
      binCache.set(configured, candidate);
      return candidate;
    } catch {
      // The next directory may contain the executable.
    }
  }
  if (!/^[a-zA-Z0-9_.+][a-zA-Z0-9_.+-]*$/.test(configured)) return configured;
  const shell = process.env.SHELL || "/bin/zsh";
  return new Promise((resolve) => {
    execFile(shell, ["-lic", `command -v -- ${configured}`], { timeout: 10000 }, (err, out) => {
      const line = out.trim().split("\n").at(-1);
      const found = !err && line?.startsWith("/") ? line : configured;
      binCache.set(configured, found);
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
  name: "bridge", label: "Agentic Voice Relay", bin: "",
  actions: {
    bridge_adapters: {
      readOnly: true,
      description: "List the available adapters and their actions as YAML.",
      run: () => {
        const list: AdapterInventory = [...new Set([...tools.values()].map((entry) => entry.adapter))].map((adapter) => ({
          adapter: adapter.name, label: adapter.label, bin: adapter.bin,
          actions: Object.keys(adapter.actions),
        }));
        return serializeAdapterInventory(list);
      },
    },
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

// ---------- configured commands ----------
const commandAdapter: Adapter = { name: "command", label: "Command", bin: "", actions: {} };

function fill(text: string, values: Record<string, string | undefined>) {
  return text.replace(/\{([A-Za-z_][\w-]*)\}/g, (_, name: string) => values[name] ?? "");
}

function fillArgs(args: ToolArguments, values: Record<string, string | undefined>): ToolArguments {
  return Object.fromEntries(Object.entries(args).flatMap(([key, value]) => {
    if (typeof value !== "string") return [[key, value]];
    const [only] = /^\{[A-Za-z_][\w-]*\}$/.test(value) ? placeholders(value) : [];
    if (only && values[only] === undefined) return [];
    return [[key, fill(value, values)]];
  }));
}

function findTool(name: string): ToolEntry | undefined {
  return Object.hasOwn(bridgeAdapter.actions, name)
    ? { adapter: bridgeAdapter, action: bridgeAdapter.actions[name] }
    : tools.get(name);
}

function commandAction(name: string, command: CommandConfig): Action {
  const target = command.tool ? findTool(command.tool) : undefined;
  const invalid = (message: string) => new Error(`Invalid command "${name}" in bridge config: ${message}`);
  if (findTool(name)) throw invalid(`tool ${name} is already registered.`);
  if (command.tool && !target) {
    throw invalid(Object.hasOwn(config.commands, command.tool)
      ? `tool ${command.tool} is another command.` : `unknown tool ${command.tool}.`);
  }
  const accepted = target ? propertiesFor(target.action) : {};
  const unknown = Object.keys(command.args ?? {}).find((key) => !Object.hasOwn(accepted, key));
  if (unknown) throw invalid(`${command.tool} does not accept ${unknown}.`);
  const missing = target?.action.required?.find((key) => !Object.hasOwn(command.args ?? {}, key));
  if (missing) throw invalid(`args must set ${missing} for ${command.tool}.`);
  const mistyped = Object.entries(command.args ?? {}).find(([key, value]) =>
    typeof value === "string" && placeholders(value).length ? accepted[key].type !== "string" : !matchesType(value, accepted[key]));
  if (mistyped) throw invalid(`${command.tool} expects ${mistyped[0]} to be ${accepted[mistyped[0]].type}.`);

  const params = Object.entries(command.params ?? {});
  const phrases = command.triggers?.map((phrase) => `"${phrase}"`).join(", ");
  return {
    description: command.description + (phrases ? ` Use when the user says ${phrases}.` : ""),
    params: Object.fromEntries(params.map(([key, param]) => [key, {
      type: "string", description: typeof param === "string" ? param : param.description,
    }])),
    required: params.filter(([, param]) => typeof param === "string" || !param.optional).map(([key]) => key),
    readOnly: target ? target.action.readOnly : true,
    needsApproval: target?.action.needsApproval,
    run: async (_ctx, args) => {
      const values = Object.fromEntries(params.map(([key]) => [key, args[key] as string | undefined]));
      const prompt = command.prompt ? fill(command.prompt, values) : "";
      if (!target) return prompt;
      const output = await callTool(target, {
        ...fillArgs(command.args ?? {}, values),
        ...(args.confirmed !== undefined ? { confirmed: args.confirmed } : {}),
      });
      return prompt ? `${output}\n\n${prompt}` : output;
    },
  };
}

function loadCommands() {
  const actions = Object.entries(config.commands).map(([name, command]) => [name, commandAction(name, command)] as const);
  for (const [name, action] of actions) {
    commandAdapter.actions[name] = action;
    tools.set(name, { adapter: commandAdapter, action });
  }
}

const builtInInstructions =
  "Drive coding-agent apps on this Mac through their CLIs. Prefer these tools over computer use. " +
  "Use tasks to list voice-started work and check_in for a specific project or task. Tools tagged [needs user approval] require a spoken/typed yes first. " +
  "When a user names an agent for an Orca task, pass its ID as agent in orca_start_task and keep the task prompt unchanged. " +
  "Omit agent when the user leaves the choice to the bridge. " +
  "Use orca_create_worktree, orca_new_terminal, and orca_read_terminal for direct Orca operations. " +
  "Identify the requested project or worktree before calling these tools. Ask the user if the target is unclear.";

function serverInstructions() {
  const commands = Object.entries(config.commands).map(([name, { description, triggers }]) =>
    `- ${name}: ${description}${triggers?.length ? ` Phrases: ${triggers.map((t) => `"${t}"`).join(", ")}.` : ""}`);
  return [
    config.instructionsMode === "replace" ? "" : builtInInstructions,
    config.instructions?.trim() ?? "",
    commands.length ? "Configured commands. Call the tool when the user says one of its phrases or asks for it:\n" + commands.join("\n") : "",
  ].filter(Boolean).join("\n\n");
}

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

async function loadAdapters() {
  const files = (await readdir(ADAPTER_DIR)).filter((f) => !f.startsWith("_") && (f.endsWith(".js") || f.endsWith(".mjs")));
  for (const f of files.sort()) {
    try {
      const { default: adapter } = await import(pathToFileURL(join(ADAPTER_DIR, f)).href) as { default: Adapter };
      if (!adapter || typeof adapter.name !== "string" || !adapter.name || typeof adapter.bin !== "string" ||
          (adapter.label !== undefined && typeof adapter.label !== "string")) {
        throw new Error("Invalid adapter metadata.");
      }
      const entries = Object.entries(adapter.actions).map(([name, action]) => {
        if (!name || !action || typeof action.description !== "string" ||
            (typeof action.run === "function") === (typeof action.args === "function")) {
          throw new Error(`Invalid action ${name || "<unnamed>"}.`);
        }
        return [`${adapter.name}_${name}`, { adapter, action }] as const;
      });
      const conflict = entries.find(([name]) => tools.has(name) || Object.hasOwn(bridgeAdapter.actions, name));
      if (conflict) throw new Error(`Tool ${conflict[0]} is already registered.`);
      for (const [name, entry] of entries) tools.set(name, entry);
    } catch (e) {
      process.stderr.write(`agentic-voice-relay: failed to load adapter ${f}: ${errorMessage(e)}\n`);
    }
  }
}

function toolSchema(name: string, { adapter, action }: ToolEntry) {
  const properties = propertiesFor(action);
  const required = [...(action.required || [])];
  if (action.needsApproval && !required.includes("confirmed")) required.push("confirmed");
  const tag = action.readOnly ? "[read-only] " : action.needsApproval ? "[needs user approval] " : "";
  return {
    name,
    description: `${tag}${adapter.label || adapter.name}: ${action.description}`,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
    annotations: {
      readOnlyHint: Boolean(action.readOnly),
      ...(action.needsApproval ? { destructiveHint: true } : {}),
    },
  };
}

function propertiesFor(action: Action): Record<string, ParameterSchema> {
  const properties = { ...action.params };
  if (action.needsApproval) {
    properties.confirmed = {
      type: "boolean",
      description: "Set true only after the user has explicitly approved this exact step.",
    };
  }
  return properties;
}

function matchesType(value: unknown, schema: ParameterSchema): boolean {
  const { items } = schema;
  switch (schema.type) {
    case "array":
      return Array.isArray(value) && (!items || value.every((item) => matchesType(item, items)));
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    case "integer":
      return typeof value === "number" && Number.isSafeInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "string":
    case "boolean":
      return typeof value === schema.type;
    case "null":
      return value === null;
    default:
      return true;
  }
}

async function callTool({ adapter, action }: ToolEntry, args: ToolArguments) {
  for (const name of action.required || []) {
    if (!Object.hasOwn(args, name) || args[name] === "") throw new Error(`Missing required argument: ${name}`);
  }
  const properties = propertiesFor(action);
  for (const [name, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, name)) throw new Error(`Unknown argument: ${name}`);
    const schema = properties[name];
    if (!matchesType(value, schema)) {
      const type = schema.type === "array" && schema.items ? `an array of ${schema.items.type}` : schema.type;
      throw new Error(`Argument ${name} must be ${type}.`);
    }
  }
  if (action.needsApproval && args.confirmed !== true) {
    return "Not run: this step needs the user's explicit approval. Ask them, then call again with confirmed: true.";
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
    throw new Error(`Command ${why}: ${adapter.bin}\n${res.stderr || res.stdout}`);
  }
  if (action.format) {
    try { return clip(action.format(res.stdout, args)); }
    catch (e) { throw new Error(`Formatter failed: ${errorMessage(e)}\n${res.stdout}`); }
  }
  return clip(res.stdout || res.stderr || "(no output)");
}

// ---------- MCP over stdio (newline-delimited JSON-RPC) ----------
const requestId = z.union([z.string(), z.number().int()]);
const objectParams = z.record(z.string(), z.unknown());
const requestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: requestId.optional(),
  method: z.string().min(1),
  params: objectParams.optional(),
});
const toolCallSchema = z.object({
  name: z.string().min(1),
  arguments: objectParams.optional(),
});
const protocolVersions = ["2025-06-18", "2025-03-26", "2024-11-05"];
type RequestId = z.infer<typeof requestId>;

const send = (msg: object) => process.stdout.write(JSON.stringify(msg) + "\n");
const reply = (id: RequestId, result: object) => send({ jsonrpc: "2.0", id, result });
const fail = (id: RequestId | null, code: number, message: string) => send({ jsonrpc: "2.0", id, error: { code, message } });

async function handle({ id, method, params }: z.infer<typeof requestSchema>) {
  if (id === undefined) return;
  try {
    switch (method) {
      case "initialize": {
        const version = params?.protocolVersion;
        if (version !== undefined && typeof version !== "string") return fail(id, -32602, "Invalid protocolVersion");
        return reply(id, {
          protocolVersion: version && protocolVersions.includes(version) ? version : protocolVersions[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "agentic-voice-relay", version: "0.1.0" },
          instructions: serverInstructions(),
        });
      }
      case "ping":
        return reply(id, {});
      case "tools/list":
        return reply(id, {
          tools: [
            ...Object.entries(bridgeAdapter.actions).map(([name, action]) => toolSchema(name, { adapter: bridgeAdapter, action })),
            ...[...tools.entries()].map(([n, t]) => toolSchema(n, t)),
          ],
        });
      case "tools/call": {
        const call = toolCallSchema.safeParse(params);
        if (!call.success) return fail(id, -32602, "Invalid tool call parameters");
        const { name, arguments: args } = call.data;
        const entry = findTool(name);
        if (!entry) return fail(id, -32602, `Unknown tool: ${name}`);
        const text = await callTool(entry, args ?? {});
        return reply(id, { content: [{ type: "text", text }] });
      }
      default:
        return fail(id, -32601, `Method not found: ${method}`);
    }
  } catch (e) {
    if (method === "tools/call") return reply(id, { content: [{ type: "text", text: clip(`Error: ${errorMessage(e)}`) }], isError: true });
    fail(id, -32603, errorMessage(e));
  }
}

await loadAdapters();
loadCommands();
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg: unknown;
  try { msg = JSON.parse(line); } catch { return fail(null, -32700, "Parse error"); }
  const parsed = requestSchema.safeParse(msg);
  if (!parsed.success) return fail(null, -32600, "Invalid Request");
  void handle(parsed.data);
});
