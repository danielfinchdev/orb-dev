// What the `orb` command (src/cli/orb.mjs) and the engine's MCP server for outside callers (src/engine/host/mcp-external.mjs)
// both need to agree on. No imports: the command loads this without the engine.

// The file the server writes in Orb's data folder while it runs: its port and pid, nothing secret (the token comes from the
// caller's own environment).
export const DISCOVERY_FILE = 'mcp-externo.json';
// Bumped when a tool or its answer changes in a way an older `orb` command cannot read.
export const CONTROL_PROTOCOL = 1;
