import { callBridge } from "./client.js";
import { serveMcp } from "./mcp.js";

/**
 * `ns mcp-bridge`: the MCP server an AI run uses to reach Night Shift's built-in connectors. It
 * holds only a per-run token (never the install token), which lets it list and call the tools that
 * run's worker is granted, and nothing else. Launched by Night Shift with the token in its
 * environment; stdout carries MCP only.
 */
export async function runBridge() {
  const pipe = process.env.NIGHT_SHIFT_PIPE;
  const token = process.env.NIGHT_SHIFT_BRIDGE_TOKEN;
  if (!pipe || !token) {
    process.stderr.write("mcp-bridge is started by Night Shift for an AI run; it can't be run by hand.\n");
    process.exit(2);
  }
  await serveMcp(process.stdin, process.stdout, {
    list: async () => (await callBridge(pipe, token, "list")) as any,
    call: (name, args) => callBridge(pipe, token, "call", { name, args }),
    log: (m) => process.stderr.write(m + "\n"),
  });
  process.exit(0);
}
