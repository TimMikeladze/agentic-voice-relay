import { getBridgeConfig } from "./config.js";
import type { TaskInput } from "./state.js";
import { recordTask } from "./task-registry.js";

export async function trackTask(task: TaskInput, output: string): Promise<string> {
  try {
    await recordTask(getBridgeConfig().stateFile, task);
  } catch (error) {
    return `${output.trimEnd()}\n\nThe action succeeded. Task registry write failed: ${error instanceof Error ? error.message : String(error)}`;
  }
  return output;
}
