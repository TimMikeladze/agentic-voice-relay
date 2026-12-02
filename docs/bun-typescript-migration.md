# Bun and TypeScript migration

1. Add a Bun lockfile and strict TypeScript build. Compile the server, adapters, and desktop installer to Node 18-compatible ESM in `dist/`. Keep the Node runtime and continue loading external `.mjs` adapters from `AGENTIC_VOICE_RELAY_ADAPTERS`.
2. Always pass `--agent` when starting an Orca task. Use the tool call's `agent`, then `AGENTIC_VOICE_RELAY_DEFAULT_AGENT`, then Orca's installed default. Advertise the override in the tool schema and initialization instructions so the voice client can supply it without editing the task prompt. Preserve the configured default when updating Claude Desktop registration.
3. Port the protocol and adapter tests to `bun test` with TypeScript fixtures. Run the compiled server under Node. Cover all three agent choices, an override followed by a default call, legacy adapter discovery, desktop registration in a temporary home, and the existing tmux flow on a dedicated socket.
