#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bridgeConfigPath, readBridgeConfig } from "./config.js";
import { probeServer, serverPath } from "./check-config.js";
import { packageRoot, setup } from "./setup.js";

const usage = `Usage: agentic-voice-relay [command] [options]

Commands:
  setup          Install tools, write the config, and register with Claude Desktop (default)
  check [path]   Start the bridge against a config file and report errors
  serve          Run the MCP server on stdio (what Claude Desktop runs)

Setup options:
  --yes          Accept every default and install missing tools without asking
  --no-install   Never run installers
`;

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((arg) => arg.startsWith("-")));
const [command = "setup", ...rest] = argv.filter((arg) => !arg.startsWith("-"));

function check(path: string) {
  const result = probeServer(process.execPath, [serverPath], { ...process.env, AGENTIC_VOICE_RELAY_CONFIG: path });
  if (!result.ok) {
    console.error(`Config check failed for ${path}\n${result.error}`);
    return 1;
  }
  const commands = Object.keys(readBridgeConfig(path).config.commands ?? {});
  console.log(`Config OK: ${path}`);
  console.log(`Tools: ${result.tools.length}`);
  console.log(`Commands: ${commands.length ? commands.join(", ") : "none"}`);
  return 0;
}

if (flags.has("--help") || flags.has("-h") || command === "help") {
  console.log(usage);
} else if (flags.has("--version") || flags.has("-v")) {
  console.log((JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as { version: string }).version);
} else if (command === "setup") {
  const yes = flags.has("--yes") || flags.has("-y");
  try {
    await setup({
      yes,
      interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
      allowInstall: !flags.has("--no-install"),
    });
  } catch (error) {
    const cancelled = error instanceof Error && (error.name === "AbortError" || /aborted/i.test(error.message));
    console.error(cancelled ? "\nSetup cancelled. Steps already shown as ok were applied; run setup again to continue."
      : `\n${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
} else if (command === "check") {
  process.exitCode = check(bridgeConfigPath(rest[0]));
} else if (command === "serve") {
  await import("./server.js");
} else {
  console.error(`Unknown command: ${command}\n\n${usage}`);
  process.exitCode = 2;
}
