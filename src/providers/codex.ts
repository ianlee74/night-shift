import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineProvider, type Capability, type ModelInfo, type ProviderError, type ProviderRunRequest, type RunEvent, type Usage } from "../sdk/index.js";

/**
 * OpenAI's Codex CLI as an AI provider, signed in with a ChatGPT plan or an OpenAI API key: `ask`
 * is `codex exec --output-schema`, and `run` is a Codex session in the work's folder, streamed as
 * JSONL into a transcript.
 *
 * - Subscription mode uses the sign-in kept in the account folder (CODEX_HOME). `CODEX_API_KEY`
 *   (which outranks any sign-in) and `OPENAI_API_KEY` are removed from the child's environment, so
 *   a key in Night Shift's own environment can't switch billing.
 * - API-key mode sets `CODEX_API_KEY` from this instance's secret, for that child only.
 * - The user's own config.toml is ignored (`--ignore-user-config`), so only the run's MCP servers
 *   load; nothing prompts (`approval_policy="never"`).
 * - Codex picks its own session (thread) ids, so Night Shift's session id is mapped to the thread
 *   in this instance's data folder (and found again in the transcript, for another instance).
 * - Programs are spawned with argument arrays, never a shell.
 */

interface Cfg {
  command?: string[];
  auth: "subscription" | "api_key";
  codexHome?: string;
  model?: string;
  askModel?: string;
  timeoutMin: number;
}

/** Codex's run tools by what they need: these only read. Anything else (Edit, Write, Bash) writes in the folder. */
const READ_ONLY_TOOLS = new Set(["Read", "Glob", "Grep", "LS", "WebSearch", "WebFetch"]);

const USAGE_LIMIT_TEXT = /hit your usage limit|usage limit|quota exceeded|out of credits|spend cap|rate limit/i;
const SIGNED_OUT_TEXT = /not logged in|codex login|refresh token|unauthorized|invalid[_ ]api[_ ]key|\b401\b/i;
/**
 * Sign-ins are kept in the account folder's auth.json (Codex's default "file" store). Every call
 * says so, because runs ignore the user's config.toml, where another store might be chosen.
 */
const FILE_STORE = ["-c", 'cli_auth_credentials_store="file"'];

function perr(code: ProviderError["code"], message: string, resetsAt?: string): ProviderError {
  return Object.assign(new Error(message), { code, resetsAt }) as ProviderError;
}

export default defineProvider({
  kind: "provider",
  type: "codex",
  title: "Codex (OpenAI)",
  description: "Runs OpenAI's Codex program on this computer, signed in with your ChatGPT plan or an OpenAI API key.",
  secrets: ["apiKey"],
  secretHelp: {
    apiKey: "Only for auth \"api_key\": an OpenAI API key, from platform.openai.com → API keys. Subscription mode uses your Codex sign-in instead.",
  },
  configSchema: (z) =>
    z.object({
      command: z
        .array(z.string().describe("One part of the command: the program first, then each extra argument on its own line."))
        .min(1, { error: "Add the program to run, or leave this empty" })
        .optional()
        .describe("The Codex program to run, followed by any extra arguments, one per line. Leave empty to use the codex program found on your PATH.")
        .meta({ title: "Program to run" }),
      auth: z
        .enum(["subscription", "api_key"], { error: "Choose a ChatGPT subscription or an OpenAI API key" })
        .default("subscription")
        .describe("How Codex signs in. A subscription uses your ChatGPT sign-in (Plus, Pro, Business, Enterprise); an API key uses the key saved in this provider's secrets and is billed by usage.")
        .meta({ title: "Sign-in method", options: { subscription: "ChatGPT subscription", api_key: "OpenAI API key" } }),
      codexHome: z
        .string()
        .optional()
        .describe("A folder where Codex keeps this account's sign-in and sessions, so you can use more than one account side by side. Leave empty to use Codex's usual folder.")
        .meta({ title: "Account folder" }),
      model: z
        .string()
        .optional()
        .describe("Used only by a job step that names no model (Settings → AI picks a model for each job). Leave empty to use Codex's own default then.")
        .meta({ title: "Default model", suggest: "model" }),
      askModel: z
        .string()
        .optional()
        .describe("Used only for questions (not agent runs) by a job step that names no model. Leave empty to use the default model above.")
        .meta({ title: "Model for questions", suggest: "model" }),
      timeoutMin: z
        .number({ error: "Enter a number" })
        .positive({ error: "Enter a number of minutes above 0" })
        .default(60)
        .describe("How long a question or agent run may take before it is stopped, in minutes.")
        .meta({ title: "Time limit (minutes)" }),
    }),
  create: (ctx) => {
    const cfg = ctx.config as Cfg;
    /** The program and its leading arguments, looked up on each call (the Codex app's copy moves when it updates). */
    const command = () => cfg.command ?? defaultCommand();
    const program = () => command()[0]!;

    async function env(): Promise<NodeJS.ProcessEnv> {
      const e: NodeJS.ProcessEnv = { ...process.env };
      delete e.CODEX_API_KEY;
      delete e.OPENAI_API_KEY;
      delete e.CODEX_ACCESS_TOKEN;
      delete e.ELECTRON_RUN_AS_NODE;
      if (cfg.codexHome) {
        fs.mkdirSync(cfg.codexHome, { recursive: true });
        e.CODEX_HOME = cfg.codexHome;
      }
      if (cfg.auth === "api_key") {
        const key = await ctx.secret("apiKey");
        if (!key) throw perr("signed_out", `${ctx.name} uses an API key, but none is saved. Set it with: ns secret set provider ${ctx.id} apiKey`);
        e.CODEX_API_KEY = key;
      }
      return e;
    }

    const costSource: Usage["costSource"] | undefined = cfg.auth === "subscription" ? "api-equivalent" : undefined;
    /** Codex reports the thread's running total; a run's usage is what it added since `base`. */
    const usageOf = (t: Totals, base?: Totals): Usage => {
      const d = (k: keyof Totals) => Math.max(0, (t[k] ?? 0) - (base?.[k] ?? 0));
      return {
        inputTokens: Math.max(0, d("input_tokens") - d("cached_input_tokens")),
        outputTokens: d("output_tokens"),
        cacheReadTokens: d("cached_input_tokens"),
        cacheWriteTokens: d("cache_write_input_tokens"),
        ...(costSource ? { costSource } : {}),
      };
    };

    // Night Shift session id → Codex thread, with the thread's usage total so far.
    const mapFile = ctx.dataDir ? path.join(ctx.dataDir, "threads.json") : null;
    type Thread = { thread: string; totals?: Totals };
    const readMap = (): Record<string, Thread> => {
      try {
        return mapFile ? JSON.parse(fs.readFileSync(mapFile, "utf8")) : {};
      } catch {
        return {};
      }
    };
    const remember = (session: string, t: Thread) => {
      if (!mapFile) return;
      const m = readMap();
      m[session] = t;
      fs.mkdirSync(path.dirname(mapFile), { recursive: true });
      fs.writeFileSync(mapFile, JSON.stringify(m));
    };
    /** The Codex thread of a Night Shift session: from the map, else from its transcript. */
    const threadOf = (session: string, transcriptPath?: string): Thread | null => {
      const m = readMap()[session];
      if (m) return m;
      if (!transcriptPath) return null;
      let found = null as Thread | null;
      try {
        for (const l of fs.readFileSync(transcriptPath, "utf8").split("\n")) {
          if (!l.includes("thread.started") && !l.includes("turn.completed")) continue;
          try {
            const ev = JSON.parse(l);
            if (ev.type === "thread.started" && ev.thread_id) found = { thread: ev.thread_id, totals: found?.totals };
            if (ev.type === "turn.completed" && found) found.totals = ev.usage;
          } catch {}
        }
      } catch {}
      return found;
    };

    function exec(args: string[], input: string, timeoutMs: number, e: NodeJS.ProcessEnv, cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
      return new Promise((resolve) => {
        const [file, ...pre] = command();
        const child = execFile(file!, [...pre, ...args], { cwd, env: e, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true, encoding: "utf8" }, (err, stdout, stderr) => {
          const x = err as (NodeJS.ErrnoException & { code?: number | string }) | null;
          resolve({ code: x ? (typeof x.code === "number" ? x.code : x.code === "ENOENT" ? 127 : 1) : 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
        });
        child.stdin?.end(input);
      });
    }

    const neutralDir = () => {
      const d = path.join(os.tmpdir(), "night-shift-ask");
      fs.mkdirSync(d, { recursive: true });
      return d;
    };

    function notFound(): ProviderError {
      return perr("signed_out", `Codex wasn't found (${program()}). Install the Codex app or the Codex CLI (npm install -g @openai/codex), or set the provider's "Program to run".`);
    }

    function classify(text: string): ProviderError | null {
      if (USAGE_LIMIT_TEXT.test(text)) return perr("usage_limit", `Codex usage limit: ${text.slice(0, 300)}`, resetOf(text));
      if (SIGNED_OUT_TEXT.test(text)) return perr("signed_out", `Codex isn't signed in: ${text.slice(0, 200)}`);
      return null;
    }

    /** Options every `codex exec` gets: JSONL out, no user config, never asks. */
    const common = (cwd: string, sandbox: "read-only" | "workspace-write", system?: string, model?: string) => {
      const a = ["exec", "--json", "--skip-git-repo-check", "--ignore-user-config", "-C", cwd, "-s", sandbox, ...FILE_STORE, "-c", 'approval_policy="never"'];
      if (system) a.push("-c", `developer_instructions=${toml(system)}`);
      if (model) a.push("-m", model);
      return a;
    };

    return {
      sessionScope: () => `codex:${cfg.codexHome ? path.resolve(cfg.codexHome).toLowerCase() : "default"}`,
      eventsOf,
      /** Continues a session by hand: `codex resume <thread>` in a console window of its own, in the work's folder. */
      async openSession(req) {
        const t = threadOf(req.sessionId);
        if (!t || !/^[A-Za-z0-9_-]{1,128}$/.test(t.thread)) throw new Error("Codex has no session for this work");
        const e = await env();
        await new Promise<void>((resolve, reject) => {
          const [file, ...pre] = command();
          const child = spawn(file!, [...pre, ...FILE_STORE, "resume", t.thread], { cwd: req.cwd, env: e, stdio: "ignore", detached: true, windowsHide: false });
          child.once("error", (err) => reject((err as NodeJS.ErrnoException).code === "ENOENT" ? notFound() : err));
          child.once("exit", () => resolve());
        });
      },
      /** Subscription sign-in: `codex login` (ChatGPT, in the browser) in a console window of its own, with this instance's account folder. */
      ...(cfg.auth === "subscription"
        ? {
            async signIn() {
              const e = await env();
              await new Promise<void>((resolve, reject) => {
                const [file, ...pre] = command();
                const child = spawn(file!, [...pre, ...FILE_STORE, "login"], { cwd: neutralDir(), env: e, stdio: "ignore", detached: true, windowsHide: false });
                child.once("error", (err) => reject((err as NodeJS.ErrnoException).code === "ENOENT" ? notFound() : err));
                child.once("exit", () => resolve());
              });
            },
          }
        : {}),

      /** Codex's structured output is always strict: an open map (a record) can't be described. */
      canAsk: (jsonSchema) => !hasOpenMap(jsonSchema),

      async ask(req) {
        const { $schema: _draft, ...schema } = req.jsonSchema as Record<string, unknown>;
        const dir = fs.mkdtempSync(path.join(neutralDir(), "schema-"));
        const schemaFile = path.join(dir, "schema.json");
        fs.writeFileSync(schemaFile, JSON.stringify(strictSchema(schema)));
        try {
          const args = [...common(neutralDir(), "read-only", req.system, req.model ?? cfg.askModel ?? cfg.model), "--ephemeral", "--output-schema", schemaFile, "-"];
          const r = await exec(args, req.prompt, cfg.timeoutMin * 60_000, await env(), neutralDir());
          if (r.code === 127) throw notFound();
          const p = parseLines(r.stdout);
          if (!p.answer) {
            const why = [p.error, r.stderr].filter(Boolean).join("\n").trim();
            throw classify(why) ?? new Error(`Codex gave no answer (exit ${r.code}): ${why.slice(0, 300)}`);
          }
          let value: unknown;
          try {
            value = JSON.parse(p.answer);
          } catch {
            throw new Error("Codex's answer wasn't JSON");
          }
          return { value: dropOptionalNulls(value, schema), ...(p.totals ? { usage: usageOf(p.totals) } : {}), ...(p.thread ? { sessionId: p.thread } : {}) };
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      },

      async run(req) {
        const e = { ...(await env()), ...(req.env ?? {}) };
        const prior = req.resume ? threadOf(req.sessionId, req.transcriptPath) : null;
        if (req.resume && !prior) ctx.log(`session ${req.sessionId} has no Codex thread yet; starting it fresh`);
        const first = await runOnce(req, e, prior);
        // A thread Codex no longer has (or never saved) starts fresh.
        if (prior && first.missingSession) {
          ctx.log(`Codex thread ${prior.thread} wasn't found; starting session ${req.sessionId} fresh`);
          return finish(await runOnce(req, e, null), null, req.model ?? cfg.model);
        }
        return finish(first, prior, req.model ?? cfg.model);
      },

      modelsComplete: false,
      /** The models Codex lists for this sign-in (`codex debug models`). */
      async listModels(): Promise<ModelInfo[]> {
        const r = await exec([...FILE_STORE, "debug", "models"], "", 60_000, await env(), neutralDir());
        if (r.code === 127) throw notFound();
        let models: any[];
        try {
          models = JSON.parse(r.stdout)?.models ?? [];
        } catch {
          throw classify(r.stderr) ?? new Error(`Couldn't read Codex's models: ${r.stderr.slice(0, 200)}`);
        }
        return models
          .filter((m) => typeof m?.slug === "string" && m.visibility !== "hide")
          .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
          .map((m) => ({
            id: m.slug,
            title: m.display_name ?? m.slug,
            ...(m.description ? { description: m.description } : {}),
            capabilities: ["agent", "ask", ...((m.input_modalities ?? []).includes("image") ? ["vision"] : []), ...(Number(m.context_window) >= 500_000 ? ["long-context"] : [])] as Capability[],
          }));
      },

      async status() {
        if (cfg.auth === "api_key") {
          const key = await ctx.secret("apiKey");
          return key ? { ok: true, detail: "API key saved" } : { ok: false, detail: "No API key saved" };
        }
        const r = await exec([...FILE_STORE, "login", "status"], "", 30_000, await env(), neutralDir());
        if (r.code === 127) return { ok: false, detail: notFound().message };
        const text = `${r.stderr}\n${r.stdout}`.trim();
        if (r.code === 0 && /logged in|configured/i.test(text) && !/not logged in/i.test(text)) return { ok: true, detail: text.split("\n")[0]!.trim() };
        return { ok: false, detail: /not logged in/i.test(text) ? "Codex isn't signed in. Sign in with your ChatGPT account." : `Couldn't read Codex's sign-in: ${text.slice(0, 200)}` };
      },
    };

    function finish(r: RunOutcome, prior: Thread | null, model?: string) {
      if (r.aborted) throw perr("aborted", "The run was stopped.");
      if (r.timedOut) throw new Error(`The run took longer than ${cfg.timeoutMin} minutes and was stopped`);
      if (!r.completed) {
        const why = [r.error, r.stderr].filter(Boolean).join("\n").trim();
        throw classify(why) ?? new Error(`Codex exited (${r.code}) without finishing: ${why.slice(0, 300)}`);
      }
      return { text: r.text, usage: r.totals ? usageOf(r.totals, prior?.thread === r.thread ? prior?.totals : undefined) : undefined, ...(model ? { model } : {}) };
    }

    function runOnce(req: ProviderRunRequest, e: NodeJS.ProcessEnv, prior: Thread | null): Promise<RunOutcome> {
      const tools = req.tools.map((t) => t.replace(/\(.*$/, ""));
      const writes = !req.dryRun && tools.some((t) => !READ_ONLY_TOOLS.has(t));
      if (tools.some((t) => t === "WebSearch" || t === "WebFetch")) ctx.log("Codex runs don't get Claude Code's WebSearch/WebFetch; use a web-search connection with the Brave or Tavily backend");
      const model = req.model ?? cfg.model;
      // A read-only folder (an owner's checkout): the sandbox may write only in the scratch folder, so it works there.
      const args = common(writes && req.scratchDir ? req.scratchDir : req.cwd, writes ? "workspace-write" : "read-only", req.system, model);
      // The project's read-and-write folders; Codex's sandbox reads everywhere already.
      if (writes) for (const d of req.writeDirs ?? []) args.push("--add-dir", d);
      for (const [name, s] of Object.entries(req.mcpServers)) {
        if (!/^[A-Za-z0-9_-]+$/.test(name)) continue;
        const envTable = Object.entries(s.env ?? {}).map(([k, v]) => `${toml(k)}=${toml(v)}`).join(",");
        // Night Shift's bridge checks every call against the step's grants, so Codex needn't ask.
        // Ten minutes a tool call: ask_advisor waits for another model's answer (Codex's default is 60s).
        args.push("-c", `mcp_servers.${name}={command=${toml(s.command)},args=[${s.args.map(toml).join(",")}],env={${envTable}},required=true,default_tools_approval_mode="approve",tool_timeout_sec=600}`);
      }
      if (prior) args.push("resume", prior.thread);
      args.push("-");

      fs.mkdirSync(path.dirname(req.transcriptPath), { recursive: true });
      const out = fs.createWriteStream(req.transcriptPath, { flags: "a" });
      const [file, ...pre] = command();
      const child = spawn(file!, [...pre, ...args], { cwd: req.cwd, env: e, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      const st: RunOutcome = { code: -1, stderr: "", text: "", completed: false, aborted: false, timedOut: false, missingSession: false };
      const kill = () => killTree(child.pid, () => child.kill());
      const onAbort = () => {
        st.aborted = true;
        kill();
      };
      if (req.signal.aborted) onAbort();
      req.signal.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        st.timedOut = true;
        kill();
      }, cfg.timeoutMin * 60_000);

      let buf = "";
      child.stdout!.setEncoding("utf8");
      // Whole lines, so a secret value is never split between two writes.
      const hide = req.hide?.filter((v) => v.length >= 4) ?? [];
      const hidden = (s: string) => hide.reduce((a, v) => a.split(v).join("[secret]"), s);
      child.stdout!.on("data", (chunk: string) => {
        buf += chunk;
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          const raw = hidden(buf.slice(0, i + 1));
          buf = buf.slice(i + 1);
          out.write(raw);
          const line = raw.trim();
          if (line) onLine(line);
        }
      });
      child.stderr!.setEncoding("utf8");
      child.stderr!.on("data", (c: string) => {
        if (st.stderr.length < 8000) st.stderr += c;
      });
      child.stdin!.end(req.prompt);

      function onLine(line: string) {
        let ev: any;
        try {
          ev = JSON.parse(line);
        } catch {
          return;
        }
        for (const x of eventsOf(ev)) req.onEvent(x);
        if (ev.type === "thread.started" && ev.thread_id) {
          st.thread = ev.thread_id;
          remember(req.sessionId, { thread: ev.thread_id, ...(prior && prior.thread === ev.thread_id && prior.totals ? { totals: prior.totals } : {}) });
        }
        if (ev.type === "item.completed" && ev.item?.type === "agent_message" && typeof ev.item.text === "string") st.text = ev.item.text;
        if (ev.type === "turn.completed") {
          st.completed = true;
          st.totals = ev.usage;
          if (st.thread) remember(req.sessionId, { thread: st.thread, totals: ev.usage });
          if (ev.usage) req.onEvent({ type: "usage", usage: usageOf(ev.usage, prior?.thread === st.thread ? prior?.totals : undefined) });
        }
        if (ev.type === "turn.failed") st.error = String(ev.error?.message ?? "the turn failed");
        if (ev.type === "error" && ev.message) st.error = String(ev.message);
      }

      return new Promise((resolve) => {
        const done = (code: number) => {
          clearTimeout(timer);
          req.signal.removeEventListener("abort", onAbort);
          if (buf) out.write(hidden(buf) + "\n");
          if (buf.trim()) onLine(hidden(buf).trim());
          st.stderr = hidden(st.stderr);
          out.write(JSON.stringify({ type: "nightshift_exit", code, stderr: st.stderr.slice(0, 2000) }) + "\n");
          st.code = code;
          if (code === 127 && !st.completed) st.stderr = notFound().message;
          // Codex fails before starting a thread it can't resume (its error text isn't fixed), so a
          // resume that ends without one, and not for a limit or a sign-in, starts fresh.
          if (prior && !st.thread && code !== 0 && !st.aborted && !st.timedOut && !classify(`${st.stderr}\n${st.error ?? ""}`)) st.missingSession = true;
          // The run is over once its transcript is on disk, so whoever reads it next sees all of it.
          out.end(() => resolve(st));
        };
        child.on("error", (er: NodeJS.ErrnoException) => done(er.code === "ENOENT" ? 127 : 1));
        child.on("close", (code) => done(code ?? 1));
      });
    }
  },
});

interface Totals {
  input_tokens?: number;
  cached_input_tokens?: number;
  cache_write_input_tokens?: number;
  output_tokens?: number;
}

interface RunOutcome {
  code: number;
  stderr: string;
  text: string;
  completed: boolean;
  aborted: boolean;
  timedOut: boolean;
  missingSession: boolean;
  error?: string;
  thread?: string;
  totals?: Totals;
}

/** What a finished `codex exec --json` printed: its thread, last answer, usage total and error. */
function parseLines(stdout: string) {
  const r: { thread?: string; answer?: string; totals?: Totals; error?: string } = {};
  for (const l of stdout.split("\n")) {
    let ev: any;
    try {
      ev = JSON.parse(l);
    } catch {
      continue;
    }
    if (ev.type === "thread.started") r.thread = ev.thread_id;
    if (ev.type === "item.completed" && ev.item?.type === "agent_message" && typeof ev.item.text === "string") r.answer = ev.item.text;
    if (ev.type === "turn.completed") r.totals = ev.usage;
    if (ev.type === "turn.failed") r.error = String(ev.error?.message ?? "the turn failed");
    if (ev.type === "error" && ev.message) r.error = String(ev.message);
  }
  return r;
}

/**
 * When a usage limit lifts, from Codex's "…try again at 3:05 PM." (today, local time) or "…try
 * again at Dec 9th, 2026 3:05 PM."
 */
export function resetOf(text: string, now = new Date()): string | undefined {
  const m = text.match(/try again at (.*?\d{1,2}:\d{2}\s*[AP]M)/i)?.[1]?.trim();
  if (!m) return undefined;
  const time = m.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (time) {
    const d = new Date(now);
    d.setHours((Number(time[1]) % 12) + (/pm/i.test(time[3]!) ? 12 : 0), Number(time[2]), 0, 0);
    if (d.getTime() < now.getTime()) d.setDate(d.getDate() + 1);
    return d.toISOString();
  }
  const t = Date.parse(m.replace(/(\d)(st|nd|rd|th)\b/, "$1"));
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
}

/** A schema with an object whose keys aren't listed (a record, or `additionalProperties: true`). */
export function hasOpenMap(s: any): boolean {
  if (!s || typeof s !== "object") return false;
  if (Array.isArray(s)) return s.some(hasOpenMap);
  if ((s.type === "object" || s.properties || s.additionalProperties) && s.additionalProperties !== undefined && s.additionalProperties !== false) return true;
  return Object.values(s).some(hasOpenMap);
}

/**
 * The strict form OpenAI's structured output needs: every object closed and every property
 * required, an optional property becoming "this or null" (`dropOptionalNulls` takes the nulls out).
 */
export function strictSchema(s: any): any {
  if (!s || typeof s !== "object") return s;
  if (Array.isArray(s)) return s.map(strictSchema);
  const out: any = {};
  for (const [k, v] of Object.entries(s)) out[k] = k === "properties" ? v : strictSchema(v);
  if (out.type === "object" || out.properties) {
    const props: Record<string, any> = out.properties ?? {};
    const req = new Set<string>(Array.isArray(s.required) ? s.required : []);
    out.properties = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, req.has(k) ? strictSchema(v) : { anyOf: [strictSchema(v), { type: "null" }] }]));
    out.required = Object.keys(props);
    out.additionalProperties = false;
  }
  return out;
}

/** Removes the nulls `strictSchema` let the model give for optional properties. */
export function dropOptionalNulls(v: any, s: any): any {
  if (!s || typeof s !== "object" || v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return s.items ? v.map((x) => dropOptionalNulls(x, s.items)) : v;
  if (!s.properties) {
    const alt = [...(s.anyOf ?? []), ...(s.oneOf ?? [])].find((x: any) => x?.properties);
    return alt ? dropOptionalNulls(v, alt) : v;
  }
  const req = new Set<string>(Array.isArray(s.required) ? s.required : []);
  const out: any = {};
  for (const [k, x] of Object.entries(v)) {
    if (x === null && !req.has(k)) continue;
    out[k] = s.properties[k] ? dropOptionalNulls(x, s.properties[k]) : x;
  }
  return out;
}

/** Steps for live views from one line of `codex exec --json`: the agent's words and one line per tool call. */
export function eventsOf(ev: any): RunEvent[] {
  const out: RunEvent[] = [];
  if (ev?.type === "item.completed" || ev?.type === "item.started") {
    const it = ev.item ?? {};
    const done = ev.type === "item.completed";
    if (done && it.type === "agent_message" && it.text?.trim()) out.push({ type: "text", text: it.text });
    else if (!done && it.type === "command_execution") out.push({ type: "tool", text: `Shell ${oneLine(it.command)}` });
    else if (done && it.type === "command_execution" && (it.status === "failed" || (it.exit_code ?? 0) !== 0)) out.push({ type: "tool_result", text: `error: ${oneLine(it.aggregated_output)}` });
    else if (done && it.type === "file_change") out.push({ type: "tool", text: `Edit ${oneLine((it.changes ?? []).map((c: any) => `${c.kind} ${c.path}`).join(", "))}` });
    else if (!done && it.type === "mcp_tool_call") out.push({ type: "tool", text: `${it.server}__${it.tool} ${oneLine(it.arguments)}` });
    else if (done && it.type === "mcp_tool_call" && (it.status === "failed" || it.error)) out.push({ type: "tool_result", text: `error: ${oneLine(it.error?.message ?? it.error)}` });
    else if (done && it.type === "web_search") out.push({ type: "tool", text: `WebSearch ${oneLine(it.query ?? it.action)}` });
  } else if (ev?.type === "turn.failed") out.push({ type: "result", text: String(ev.error?.message ?? "the turn failed").slice(0, 2000) });
  return out;
}

/** A TOML basic string (JSON's escapes are TOML's, but TOML also wants DEL escaped). */
export function toml(s: string): string {
  return JSON.stringify(s).replace(/\x7f/g, String.raw`\u007F`);
}

function oneLine(v: unknown) {
  const s = typeof v === "string" ? v : JSON.stringify(v ?? "");
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > 160 ? t.slice(0, 157) + "..." : t;
}

/**
 * The codex program: `codex` on the PATH. On Windows npm installs a `codex.cmd` shim, which can't
 * be spawned without a shell, so the real `codex.exe` is found next to it (in @openai/codex's
 * platform package); failing that, the copy the Codex desktop app keeps in
 * %LOCALAPPDATA%\OpenAI\Codex\bin\<build>\ (the newest, as the app keeps more than one).
 */
export function defaultCommand(env: NodeJS.ProcessEnv = process.env): string[] {
  if (process.platform !== "win32") return ["codex"];
  const dirs = (env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean);
  for (const d of dirs) if (fs.existsSync(path.join(d, "codex.exe"))) return [path.join(d, "codex.exe")];
  const triple = process.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  const pkg = process.arch === "arm64" ? "codex-win32-arm64" : "codex-win32-x64";
  for (const d of dirs) {
    if (!fs.existsSync(path.join(d, "codex.cmd"))) continue;
    const root = path.join(d, "node_modules", "@openai");
    for (const exe of [
      path.join(root, pkg, "vendor", triple, "bin", "codex.exe"),
      path.join(root, "codex", "node_modules", "@openai", pkg, "vendor", triple, "bin", "codex.exe"),
      path.join(root, "codex", "vendor", triple, "bin", "codex.exe"),
    ])
      if (fs.existsSync(exe)) return [exe];
  }
  const app = env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "OpenAI", "Codex", "bin") : null;
  if (app) {
    let builds: string[] = [];
    try {
      builds = fs.readdirSync(app);
    } catch {}
    const found = builds
      .map((b) => path.join(app, b, "codex.exe"))
      .filter((exe) => fs.existsSync(exe))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    if (found[0]) return [found[0]];
  }
  return ["codex.exe"];
}

/** Stops a process and its children (on Windows, the MCP servers Codex started). */
function killTree(pid: number | undefined, fallback: () => void) {
  if (!pid) return fallback();
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, (err) => {
      if (err) fallback();
    });
  } else fallback();
}
