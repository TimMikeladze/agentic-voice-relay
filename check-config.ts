import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const serverPath = fileURLToPath(new URL("./server.js", import.meta.url));

export interface ProbeResult {
  ok: boolean;
  tools: string[];
  error: string;
}

/** Starts the server the way Claude Desktop would and asks for its tool list. */
export function probeServer(command: string, args: string[], env: NodeJS.ProcessEnv): ProbeResult {
  const input = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
  ].map((request) => JSON.stringify(request)).join("\n") + "\n";
  const result = spawnSync(command, args, { env, input, encoding: "utf8", timeout: 30_000 });
  let tools: string[] | undefined;
  try {
    const replies = (result.stdout || "").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as {
      id: number; result?: { tools?: { name: string }[] };
    });
    tools = replies.find((reply) => reply.id === 2)?.result?.tools?.map(({ name }) => name);
  } catch {
    // Reported below with stderr.
  }
  if (result.status !== 0 || !tools) {
    return { ok: false, tools: [], error: (result.stderr || "").trim() || result.error?.message || "No tool list returned." };
  }
  return { ok: true, tools, error: "" };
}
