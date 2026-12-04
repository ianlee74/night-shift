// A fake MCP server over stdio for tests. Tools: echo (read-only hint), env (returns $TOKEN),
// boom (isError), write_note (no hint), secret_admin, and die (exits the process).
import readline from "node:readline";

const tools = [
  { name: "echo", description: "Echo back", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, annotations: { readOnlyHint: true } },
  { name: "env", description: "Show TOKEN", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "boom", description: "Always fails", inputSchema: { type: "object", properties: {} } },
  { name: "write_note", description: "Writes a note", inputSchema: { type: "object", properties: { note: { type: "string" } } } },
  { name: "secret_admin", description: "Hidden", inputSchema: { type: "object", properties: {} } },
  { name: "die", description: "Exits", inputSchema: { type: "object", properties: {} } },
];
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
let initialized = false;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") return send({ jsonrpc: "2.0", id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } });
  if (method === "notifications/initialized") return void (initialized = true);
  if (!initialized) return send({ jsonrpc: "2.0", id, error: { code: -32002, message: "not initialized" } });
  if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools } });
  if (method === "tools/call") {
    const a = params.arguments ?? {};
    switch (params.name) {
      case "echo":
        return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `echo: ${a.text}` }] } });
      case "env":
        return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: String(process.env.TOKEN ?? "") }] } });
      case "boom":
        return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "it broke" }], isError: true } });
      case "write_note":
        return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "saved" }], structuredContent: { saved: a.note } } });
      case "die":
        process.exit(3);
    }
  }
  send({ jsonrpc: "2.0", id, error: { code: -32601, message: "unknown" } });
});
