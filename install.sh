#!/bin/bash
# Registers agent-bridge with the Claude desktop app (backs up your config first).
# Usage:  bash install.sh
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
NODE="$(command -v node || true)"
CONFIG="$HOME/Library/Application Support/Claude/claude_desktop_config.json"

if [ -z "$NODE" ]; then echo "node not found on PATH. Install Node 18+ first."; exit 1; fi
ORCA="$(command -v orca || true)"
command -v tmux >/dev/null || echo "Note: tmux not found. Run: brew install tmux  (needed for the claude, codex and term adapters)"

mkdir -p "$(dirname "$CONFIG")"
[ -f "$CONFIG" ] || echo '{}' > "$CONFIG"
cp "$CONFIG" "$CONFIG.bak.$(date +%Y%m%d-%H%M%S)"

"$NODE" - "$CONFIG" "$NODE" "$DIR/server.mjs" "$ORCA" <<'JS'
const fs = require("fs");
const [cfgPath, node, server, orca] = process.argv.slice(2);
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8") || "{}");
cfg.mcpServers = cfg.mcpServers || {};
cfg.mcpServers["agent-bridge"] = {
  command: node,
  args: [server],
  ...(orca ? { env: { ORCA_BIN: orca } } : {}),
};
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n");
console.log("Added agent-bridge to", cfgPath);
JS

echo "Self-test:"
"$NODE" "$DIR/test.mjs" --live || true
echo
echo "Now quit and reopen the Claude desktop app (Cmd+Q). Then ask Claude: \"what's running?\""
