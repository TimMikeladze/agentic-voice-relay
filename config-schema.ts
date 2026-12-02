// Writes config.schema.json from the zod schema for YAML editor support.
// Runs as part of `bun run build`. Refinements (placeholder and command checks) only run at startup.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as z from "zod";
import { bridgeConfigSchema } from "./config.js";

export const schemaPath = fileURLToPath(new URL("../config.schema.json", import.meta.url));

export function configJsonSchema() {
  return {
    ...z.toJSONSchema(bridgeConfigSchema, { io: "input", unrepresentable: "any" }),
    title: "Agentic Voice Relay config",
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(schemaPath, JSON.stringify(configJsonSchema(), null, 2) + "\n");
}
