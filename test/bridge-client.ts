import { execFile } from "node:child_process";
import { chmodSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("..", import.meta.url));
export const server = join(root, "dist", "server.js");

interface RpcResponse<T> {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: T;
  error?: { code: number; message: string };
}

interface Tool {
  name: string;
  inputSchema: { properties: Record<string, { description?: string; default?: string }> };
}

export function exchange<T>(lines: string, env: NodeJS.ProcessEnv = {}): Promise<RpcResponse<T>[]> {
  return new Promise((resolve, reject) => {
    const child = execFile("node", [server], {
      env: {
        ...process.env,
        AGENT_VOICE_RELAY_ADAPTERS: undefined,
        AGENT_VOICE_RELAY_CONFIG: undefined,
        XDG_CONFIG_HOME: join(root, "dist", "test", "xdg"),
        XDG_STATE_HOME: join(root, "dist", "test", "state"),
        ...env,
      },
      timeout: 4_000,
    }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr || error.message, { cause: error }));
        return;
      }
      try {
        resolve(stdout.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin?.on("error", reject);
    child.stdin?.end(lines + "\n");
  });
}

export async function rpc<T>(method: string, params?: object, env?: NodeJS.ProcessEnv) {
  const [response] = await exchange<T>(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), env);
  if (!response?.result) throw new Error(JSON.stringify(response?.error) || "Missing RPC result");
  return response.result;
}

export function listTools(env?: NodeJS.ProcessEnv) {
  return rpc<{ tools: Tool[] }>("tools/list", undefined, env);
}

export async function call(name: string, args?: object, env?: NodeJS.ProcessEnv) {
  const result = await rpc<{ content: { text: string }[] }>("tools/call", { name, arguments: args }, env);
  return result.content[0].text;
}

export function executableFixture(name: string, directory: string) {
  const path = join(directory, name + ".mjs");
  copyFileSync(join(root, "dist", "test", "fixtures", name + ".mjs"), path);
  chmodSync(path, 0o755);
  return path;
}
