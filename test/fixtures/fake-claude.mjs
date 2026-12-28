// A stand-in for the `claude` CLI, for provider tests. Behaviour comes from the prompt (stdin):
//   HANG        hang after init (for cancel and restart); a resumed session doesn't hang
//   HANG_EARLY  hang after init, before the session is saved, the first time only
//   LIMIT       report a usage limit (resets at FAKE_CLAUDE_RESET, epoch seconds)
//   APIDOWN     report the API answering 500
//   CALL:<tool>:<json>   call a tool on the run's MCP server (one per line)
//   ASK:<json>  (ask mode) answer with this JSON instead of {kind:"code"}
// Every invocation appends {args, env} to FAKE_CLAUDE_LOG. Sessions are files in FAKE_CLAUDE_SESSIONS.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (n) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const log = process.env.FAKE_CLAUDE_LOG;
const sessions = process.env.FAKE_CLAUDE_SESSIONS;
if (log) fs.appendFileSync(log, JSON.stringify({ args, pid: process.pid, apiKey: process.env.ANTHROPIC_API_KEY ?? null, configDir: process.env.CLAUDE_CONFIG_DIR ?? null, addedClaudeMd: process.env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD ?? null }) + "\n");

if (log) process.on("exit", (code) => fs.appendFileSync(log + ".exit", JSON.stringify({ pid: process.pid, code }) + "\n"));

const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
let prompt = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (prompt += c));
process.stdin.on("end", () => void main().catch((e) => { process.stderr.write(String(e?.stack ?? e)); process.exit(1); }));

const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

/** The JSON after ASK:. An item's text reaches the prompt as a JSON string, so there its quotes are escaped. */
function asked(text) {
  const inString = text.match(/ASK:(\{\\"(?:[^"\\]|\\.)*)"/);
  const plain = inString ? JSON.parse(`"${inString[1]}"`) : text.match(/ASK:(\{.*\})/)?.[1];
  return plain && JSON.parse(plain.slice(0, plain.lastIndexOf("}") + 1));
}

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
    if (prompt.includes("APIDOWN")) {
      out({ type: "result", is_error: true, api_error_status: 500, result: "Internal server error", session_id: "x" });
      return;
    }
    const answer = asked(prompt) ?? { kind: "code" };
    out({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(answer), structured_output: answer, session_id: "ask-1", total_cost_usd: 0.002, usage, modelUsage: { "fake-model": {} } });
    return;
  }
  // stream-json run
  const resume = opt("--resume");
  const id = resume ?? opt("--session-id");
  if (resume && !fs.existsSync(path.join(sessions, id))) {
    // Like the real CLI: an error result naming it, as well as stderr.
    if (process.env.FAKE_CLAUDE_OLD_MISSING !== "1")
      out({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, session_id: id, errors: [`No conversation found with session ID: ${id}`] });
    process.stderr.write(`No conversation found with session ID: ${id}\n`);
    process.exit(1);
  }
  // Only the first run hangs (counted from the log, as the test may stop it before it gets here).
  const early = prompt.includes("HANG_EARLY") && runsLogged((a) => a[0] === "-p") <= 1;
  let mcp = [];
  const cfgFile = opt("--mcp-config");
  const cfg = cfgFile ? JSON.parse(fs.readFileSync(cfgFile, "utf8")) : { mcpServers: {} };
  const clients = {};
  for (const [name, s] of Object.entries(cfg.mcpServers)) {
    clients[name] = await connect(s);
    mcp.push({ name, status: "connected" });
  }
  out({ type: "system", subtype: "init", session_id: id, model: "fake-model", mcp_servers: mcp, tools: [] });
  if (early) return hang();
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, id), "x");
  if (/HANG(?!_EARLY)/.test(prompt)) return hang();
  if (prompt.includes("LIMIT")) {
    out({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Number(process.env.FAKE_CLAUDE_RESET) } });
    out({ type: "result", subtype: "error", is_error: true, result: "usage limit reached", session_id: id });
    process.exit(1);
  }
  if (prompt.includes("APIDOWN")) {
    out({ type: "result", subtype: "success", is_error: true, api_error_status: 500, result: "Internal server error", session_id: id });
    process.exit(1);
  }
  const results = [];
  for (const m of prompt.matchAll(/CALL:([\w-]+):(\{.*\})/g)) {
    const c = clients.nightshift;
    const r = await c.req("tools/call", { name: m[1], arguments: JSON.parse(m[2]) });
    results.push(r.content[0].text);
    out({ type: "assistant", message: { content: [{ type: "tool_use", name: `mcp__nightshift__${m[1]}`, input: JSON.parse(m[2]) }] } });
  }
  const listed = clients.nightshift ? (await clients.nightshift.req("tools/list", {})).tools.map((t) => t.name) : [];
  for (const c of Object.values(clients)) c.close();
  out({ type: "assistant", message: { content: [{ type: "text", text: "working" }] } });
  out({ type: "result", subtype: "success", is_error: false, result: JSON.stringify({ resumed: !!resume, prompt, listed, results, allowed: opt("--allowedTools") ?? "", tools: opt("--tools") }), session_id: id, total_cost_usd: 0.01, usage, modelUsage: { "fake-model": {} } });
}

/** How many invocations in FAKE_CLAUDE_LOG (this one included) match. */
function runsLogged(match) {
  if (!log || !fs.existsSync(log)) return 0;
  return fs.readFileSync(log, "utf8").split("\n").filter(Boolean).filter((l) => match(JSON.parse(l).args)).length;
}

// While hanging, touches FAKE_CLAUDE_LOG.beat so tests can see whether the process still runs.
function hang() {
  const beat = () => log && fs.writeFileSync(log + ".beat", String(Date.now()));
  beat();
  setInterval(beat, 100);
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
