# YAML configuration and state

1. Load and validate `config.yaml` at startup. Use the user's configuration directory by default or `AGENTIC_VOICE_RELAY_CONFIG` for an explicit path. Keep existing environment overrides and the per-request Orca agent override.
2. Have the desktop installer carry old bridge environment settings into YAML, preserve existing YAML settings and unrelated desktop entries, and register the YAML path. Explicit environment settings at install time update YAML. Back up the desktop registration before replacing it.
3. Type the adapter inventory and session state. Serialize the bridge's structured inventory as YAML inside the MCP tool result. Orca and tmux own task and session persistence. MCP, Claude Desktop registration, and upstream CLI responses use the formats their consumers require.

Verify precedence through the running server. Exercise installer migration, existing YAML, invalid configuration, and the YAML inventory with the Bun suite.
