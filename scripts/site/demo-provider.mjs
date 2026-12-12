// Deterministic, local AI stand-in for the public demo. All files and answers are invented.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const args = process.argv.slice(2);
const opt = (n) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const sessions = process.env.NIGHT_SHIFT_DEMO_SESSIONS;

const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
let prompt = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (prompt += c));
process.stdin.on("end", () => void main().catch((e) => { process.stderr.write(String(e?.stack ?? e)); process.exit(1); }));

const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

async function main() {
  if (args[0] === "auth") {
    out({ loggedIn: process.env.FAKE_CLAUDE_SIGNED_OUT !== "1", authMethod: "claude.ai" });
    return;
  }
  if (opt("--output-format") === "json") {
    // Like the real CLI: a "$schema" draft URI it doesn't know fails the whole call.
    if ("$schema" in JSON.parse(opt("--json-schema") ?? "{}")) {
      process.stderr.write('Error: --json-schema is not a valid JSON Schema: no schema with key or ref "$schema"\n');
      process.exit(1);
    }
    if (prompt.includes("LIMIT")) {
      out({ type: "result", is_error: true, api_error_status: 429, result: "You've hit your usage limit", session_id: "x" });
      return;
    }
    const file = prompt.match(/(?:Trail 3 service notes|December orders|Returns policy|Vintage catalog)[^\n]*/i)?.[0] ?? "";
    const output = /Trail 3 service notes/i.test(file) ? "notes" : /December orders/i.test(file) ? "spreadsheets" : /Returns policy/i.test(file) ? "documents" : "uncertain";
    const answer = { output, reason: output === "uncertain" ? "The destination is unclear" : `A clear ${output} match` };
    out({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(answer), structured_output: answer, session_id: "ask-1", total_cost_usd: 0.002, usage, modelUsage: { "fake-model": {} } });
    return;
  }
  // stream-json run
  const resume = opt("--resume");
  const id = resume ?? opt("--session-id");
  let mcp = [];
  const cfgFile = opt("--mcp-config");
  const cfg = cfgFile ? JSON.parse(fs.readFileSync(cfgFile, "utf8")) : { mcpServers: {} };
  const clients = {};
  for (const [name, s] of Object.entries(cfg.mcpServers)) {
    clients[name] = await connect(s);
    mcp.push({ name, status: "connected" });
  }
  out({ type: "system", subtype: "init", session_id: id, model: "fake-model", mcp_servers: mcp, tools: [] });
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, id), "x");
  const bridge = Object.values(clients)[0];
  if (!bridge) throw new Error("The demo designer bridge is missing");
  const samplePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "samples", "folder-organizer.yaml");
  const doc = YAML.parse(fs.readFileSync(samplePath, "utf8"));
  delete doc.sample;
  const replace = (x) => typeof x === "string" ? x.replaceAll("${folder}", process.env.NIGHT_SHIFT_DEMO_FOLDER) : Array.isArray(x) ? x.map(replace) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, replace(v)])) : x;
  const draft = replace(doc);
  // Keep the recorded walkthrough moving while using the real folder trigger.
  draft.connectors[0].config.settleMs = 0;
  draft.pipelines[0].triggers[0].intervalSec = 5;
  const addAi = /Add an AI Decide step/i.test(prompt);
  if (!addAi) {
    const sort = draft.pipelines[0].steps.find((s) => s.id === "sort");
    sort.name = "Sort by file type";
    sort.method = "rule";
    delete sort.prompt;
    delete sort.outputs;
    sort.rules = [
      { if: "lower(title) endsWith '.csv' or lower(title) endsWith '.xlsx'", then: "spreadsheets" },
      { if: "lower(title) endsWith '.txt' or lower(title) endsWith '.md'", then: "notes" },
      { if: "lower(title) endsWith '.pdf' or lower(title) endsWith '.docx'", then: "documents" },
    ];
    sort.else = "uncertain";
  }
  const input = { id: "acme-folder-organizer", yaml: YAML.stringify(draft) };
  const result = await bridge.req("tools/call", { name: "write_draft", arguments: input });
  out({ type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__nightshift__write_draft", input: { id: input.id, yaml: "(demo pipeline)" } }] } });
  const detail = result.content?.[0]?.text ?? "";
  if (detail.includes('"failed"')) throw new Error(detail);
  for (const c of Object.values(clients)) c.close();
  const message = addAi ? "I added AI Decide. It routes clear matches to Documents, Spreadsheets, or Notes and sends uncertain files to Ask me. The updated draft passes its check; use Import when you're ready." : "I drafted a folder organizer with automatic moves and an Ask me branch. I can add an AI decision before you import it.";
  out({ type: "result", subtype: "success", is_error: false, result: message, session_id: id, total_cost_usd: 0.01, usage, modelUsage: { "fake-model": {} } });
}

function connect(s) {
  const child = spawn(s.command, s.args, { env: { ...process.env, ...s.env }, stdio: ["pipe", "pipe", "inherit"] });
  let buf = "";
  let n = 0;
  const waiting = new Map();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const m = JSON.parse(line);
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    }
  });
  const req = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++n;
      waiting.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  return req("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "1" } }).then(() => {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    return { req, close: () => child.stdin.end() };
  });
}
