// A stand-in for the `codex` CLI, for provider tests. Behaviour comes from the prompt (stdin):
//   HANG_EARLY  hang before the thread starts, the first time only; HANG  hang after it starts (a resumed thread doesn't hang)
//   LIMIT       report a usage limit ("…try again at" FAKE_CODEX_RESET)
//   APIDOWN     report the service answering 503
//   CALL:<tool>:<json>   call a tool on the run's MCP server (one per line)
//   ASK:<json>  (ask mode) answer with this JSON instead of {kind:"code"}
// Every invocation appends {args, env} to FAKE_CODEX_LOG. Threads are files in FAKE_CODEX_SESSIONS
// holding the thread's usage total (each turn adds 10 input, 4 of them cached, and 5 output).
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
// Leading `-c key=value` options (before the subcommand) are kept apart, like the real CLI's root options.
const root = [];
while (argv[0] === "-c") root.push(...argv.splice(0, 2));
const args = argv;
const opt = (n) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const configs = () => args.flatMap((a, i) => (args[i - 1] === "-c" ? [a] : []));
const log = process.env.FAKE_CODEX_LOG;
const sessions = process.env.FAKE_CODEX_SESSIONS;
if (log)
  fs.appendFileSync(
    log,
    JSON.stringify({ args, root, pid: process.pid, apiKey: process.env.CODEX_API_KEY ?? null, openaiKey: process.env.OPENAI_API_KEY ?? null, codexHome: process.env.CODEX_HOME ?? null, temp: process.env.TEMP ?? null }) + "\n",
  );

const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
let prompt = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (prompt += c));
process.stdin.on("end", () => void main().catch((e) => { process.stderr.write(String(e?.stack ?? e)); process.exit(1); }));

async function main() {
  if (args[0] === "login" && args[1] === "status") {
    if (process.env.FAKE_CODEX_SIGNED_OUT === "1") {
      process.stderr.write("Not logged in\n");
      process.exit(1);
    }
    process.stderr.write("Logged in using ChatGPT\n");
    return;
  }
  if (args[0] === "debug" && args[1] === "models") {
    out({ models: [
      { slug: "fake-big", display_name: "Fake Big", description: "big", visibility: "list", priority: 2, input_modalities: ["text", "image"], context_window: 600000 },
      { slug: "fake-small", display_name: "Fake Small", visibility: "list", priority: 1, input_modalities: ["text"], context_window: 200000 },
      { slug: "fake-hidden", visibility: "hide", priority: 3 },
    ] });
    return;
  }
  if (args[0] !== "exec" || !args.includes("--json")) throw new Error(`unexpected args ${args.join(" ")}`);

  const r = args.indexOf("resume");
  const resume = r >= 0 ? args[r + 1] : null;
  if (resume && !fs.existsSync(path.join(sessions, resume))) {
    process.stderr.write(`Error: thread/resume failed: no rollout found for thread id ${resume}\n`);
    process.exit(1);
  }
  // Only the first run hangs (counted from the log, as the test may stop it before it gets here).
  if (prompt.includes("HANG_EARLY") && !resume && runsLogged() <= 1) return hang();
  const thread = resume ?? randomUUID();
  const file = path.join(sessions, thread);
  const prior = resume ? JSON.parse(fs.readFileSync(file, "utf8")) : { input_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 0 };
  const totals = { input_tokens: prior.input_tokens + 10, cached_input_tokens: prior.cached_input_tokens + 4, cache_write_input_tokens: 0, output_tokens: prior.output_tokens + 5 };
  out({ type: "thread.started", thread_id: thread });
  out({ type: "turn.started" });
  if (!args.includes("--ephemeral")) {
    fs.mkdirSync(sessions, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(prior));
  }
  if (/HANG(?!_EARLY)/.test(prompt) && !resume) return hang();
  if (prompt.includes("LIMIT")) {
    const msg = `You’ve hit your usage limit. Try again at ${process.env.FAKE_CODEX_RESET}.`;
    out({ type: "error", message: msg });
    out({ type: "turn.failed", error: { message: msg } });
    process.exit(1);
  }
  if (prompt.includes("APIDOWN")) {
    const msg = "unexpected status 503 Service Unavailable: upstream connect error";
    out({ type: "error", message: msg });
    out({ type: "turn.failed", error: { message: msg } });
    process.exit(1);
  }

  const schemaFile = opt("--output-schema");
  if (schemaFile) {
    const schema = JSON.parse(fs.readFileSync(schemaFile, "utf8"));
    // Like the real CLI (strict structured output): every object closed, every property required.
    const bad = notStrict(schema);
    if (bad) {
      out({ type: "error", message: `Invalid schema for response_format 'codex_output_schema': ${bad}` });
      out({ type: "turn.failed", error: { message: bad } });
      process.exit(1);
    }
    const asked = prompt.match(/ASK:(\{.*\})/);
    const answer = asked ? JSON.parse(asked[1]) : { kind: "code" };
    out({ type: "item.completed", item: { id: "item_0", type: "agent_message", text: JSON.stringify(answer) } });
    out({ type: "turn.completed", usage: totals });
    return;
  }

  const clients = {};
  for (const c of configs()) {
    const m = c.match(/^mcp_servers\.([\w-]+)=(.*)$/s);
    if (m) clients[m[1]] = await connect(parseToml(m[2]));
  }
  const results = [];
  let n = 0;
  for (const m of prompt.matchAll(/CALL:([\w-]+):(\{.*\})/g)) {
    const item = { id: `item_${n++}`, type: "mcp_tool_call", server: "nightshift", tool: m[1], arguments: JSON.parse(m[2]), status: "in_progress" };
    out({ type: "item.started", item });
    const res = await clients.nightshift.req("tools/call", { name: m[1], arguments: JSON.parse(m[2]) });
    results.push(res.content[0].text);
    out({ type: "item.completed", item: { ...item, status: "completed", result: res } });
  }
  const listed = clients.nightshift ? (await clients.nightshift.req("tools/list", {})).tools.map((t) => t.name) : [];
  for (const c of Object.values(clients)) c.close();
  const dev = configs().find((c) => c.startsWith("developer_instructions="));
  const text = JSON.stringify({ resumed: !!resume, thread, prompt, listed, results, sandbox: opt("-s"), developer: dev ? JSON.parse(dev.slice("developer_instructions=".length)) : null });
  out({ type: "item.completed", item: { id: `item_${n++}`, type: "agent_message", text } });
  fs.writeFileSync(file, JSON.stringify(totals));
  out({ type: "turn.completed", usage: totals });
}

function notStrict(s) {
  if (!s || typeof s !== "object") return null;
  if (Array.isArray(s)) return s.map(notStrict).find(Boolean) ?? null;
  if (s.type === "object" || s.properties) {
    if (s.additionalProperties !== false) return "additionalProperties must be false";
    const req = new Set(s.required ?? []);
    const miss = Object.keys(s.properties ?? {}).find((k) => !req.has(k));
    if (miss) return `'required' is missing '${miss}'`;
  }
  for (const v of Object.values(s)) {
    const b = notStrict(v);
    if (b) return b;
  }
  return null;
}

// Enough TOML for the inline tables the provider passes: JSON strings, arrays, tables, booleans.
function parseToml(src) {
  let i = 0;
  const ws = () => { while (/\s/.test(src[i] ?? "")) i++; };
  const str = () => {
    const start = i++;
    while (src[i] !== '"') i += src[i] === "\\" ? 2 : 1;
    i++;
    return JSON.parse(src.slice(start, i));
  };
  const val = () => {
    ws();
    if (src[i] === '"') return str();
    if (src[i] === "[") {
      i++;
      const a = [];
      for (ws(); src[i] !== "]"; ws()) {
        a.push(val());
        ws();
        if (src[i] === ",") i++;
      }
      i++;
      return a;
    }
    if (src[i] === "{") {
      i++;
      const o = {};
      for (ws(); src[i] !== "}"; ws()) {
        const k = src[i] === '"' ? str() : src.slice(i).match(/^[\w-]+/)[0];
        if (src[i - 1] !== '"') i += k.length;
        ws();
        i++; // =
        o[k] = val();
        ws();
        if (src[i] === ",") i++;
      }
      i++;
      return o;
    }
    const w = src.slice(i).match(/^\w+/)[0];
    i += w.length;
    return w === "true" ? true : w === "false" ? false : Number(w);
  };
  return val();
}

/** How many `exec --json` runs FAKE_CODEX_LOG holds, this one included. */
function runsLogged() {
  if (!log || !fs.existsSync(log)) return 0;
  return fs.readFileSync(log, "utf8").split("\n").filter(Boolean).filter((l) => { const a = JSON.parse(l).args; return a[0] === "exec" && a.includes("--json"); }).length;
}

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
