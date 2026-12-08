import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { defineProvider, type Capability, type ModelInfo, type ProviderRunRequest, type RunResult, type Usage } from "../sdk/index.js";
import { eventsOf } from "./claude-code.js";
import { perr } from "./http.js";
import { ANTHROPIC_PRICES_COPY, claudeIdOf, readAnthropicPrices, type ClaudePrice } from "./price-pages.js";

/**
 * Prices from Anthropic's price page on the models its API lists: matched by display name ("Claude
 * Opus 5.5"), else by id without a date suffix (`claude-haiku-4-5-20251001` → `claude-haiku-4-5`).
 */
export function withClaudePrices(models: ModelInfo[], rows: ClaudePrice[], from: "vendor" | "built-in"): ModelInfo[] {
  const byName = new Map(rows.map((r) => [r.name.toLowerCase(), r]));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return models.map((m) => {
    const hit = (m.title && byName.get(m.title.toLowerCase())) || byId.get(m.id.replace(/-\d{8}$/, ""));
    const family = (m.title && claudeIdOf(m.title)?.family) || hit?.family;
    return { ...m, ...(family ? { family } : {}), ...(hit ? { price: hit.price, priceFrom: from } : {}) };
  });
}

/**
 * Anthropic by API key: structured answers through the Messages API (`output_config.format`
 * json_schema) and the model list, with its capabilities, from the Models API. No model ids are
 * built in: the model comes from model routing or this instance's settings.
 *
 * Agent runs (`run`) go through the Claude Agent SDK with the same key and nothing else: no
 * settings files, no stored sign-in (the SDK gets a config folder of this instance's own), and only
 * the run's tools, permission rules and MCP servers. Calls that would ask for permission are refused.
 */

interface Cfg {
  baseUrl: string;
  model?: string;
  maxTokens: number;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  maxRetries: number;
  runTimeoutMin: number;
  maxTurns?: number;
  claudePath?: string;
}

/** The SDK's `query`, swappable in tests. */
type Query = (p: { prompt: string; options: Record<string, unknown> }) => AsyncIterable<any> & { close?(): void };
let loadQuery: () => Promise<Query> = async () => (await import("@anthropic-ai/claude-agent-sdk")).query as unknown as Query;
export function setAgentQuery(q: Query | null): void {
  loadQuery = q ? async () => q : async () => (await import("@anthropic-ai/claude-agent-sdk")).query as unknown as Query;
}

/** OS variables the agent's process needs; nothing else from Night Shift's environment goes in. */
const ENV_KEEP = /^(path|pathext|systemroot|windir|comspec|systemdrive|temp|tmp|tmpdir|userprofile|homedrive|homepath|home|appdata|localappdata|programdata|programfiles|programfiles\(x86\)|commonprogramfiles|number_of_processors|processor_architecture|os|lang|lc_all|term|shell|user|username|logname)$/i;

/**
 * The SDK's bundled Claude Code binary, outside app.asar when packaged (a native binary can't run
 * from inside it). Undefined lets the SDK find it.
 */
function bundledBinary(): string | undefined {
  try {
    const req = createRequire(import.meta.url);
    const pkg = req.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`);
    const bin = path.join(path.dirname(pkg), process.platform === "win32" ? "claude.exe" : "claude").replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    return fs.existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

/** The SDK's typed assistant errors that routing reacts to; the rest are plain errors. */
const TYPED: Record<string, "signed_out" | "usage_limit"> = { authentication_failed: "signed_out", billing_error: "usage_limit", rate_limit: "usage_limit", overloaded: "usage_limit" };
/** Fallback for errors the SDK throws as text (e.g. the process exiting). */
const SIGNED_OUT = /\binvalid api key\b|\bauthentication_error\b/i;
const LIMITED = /\brate[_ ]limit(ed)?\b|\boverloaded_error\b|\bcredit balance is too low\b/i;

const DROP = new Set(["$schema", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "maxItems", "uniqueItems", "minProperties", "maxProperties"]);

/**
 * The schema as the API accepts it: unsupported constraints removed (Night Shift still validates
 * the answer against the full schema) and every object closed. Returns undefined when the schema
 * needs something the API can't do, such as an open map.
 */
export function apiSchema(s: any): any {
  if (Array.isArray(s)) {
    const out = s.map(apiSchema);
    return out.includes(undefined) ? undefined : out;
  }
  if (!s || typeof s !== "object") return s;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s)) {
    if (DROP.has(k)) continue;
    if (k === "minItems" && typeof v === "number" && v > 1) continue;
    if (k === "additionalProperties") {
      if (v === false) out[k] = false;
      else if (v === true || (v && typeof v === "object" && Object.keys(v).length)) return undefined;
      continue;
    }
    if (v && typeof v === "object") {
      const inner = apiSchema(v);
      if (inner === undefined) return undefined;
      out[k] = inner;
    } else out[k] = v;
  }
  if (out.type === "object" || out.properties) out.additionalProperties = false;
  return out;
}

export function capabilitiesOf(m: { capabilities?: any; max_input_tokens?: number | null }): Capability[] {
  const caps = m.capabilities;
  const out: Capability[] = [];
  // Old catalogue entries may have no capabilities object; text models still answer asks.
  if (!caps || caps.structured_outputs?.supported !== false) out.push("ask");
  // Every chat model can drive an agent run (through the Agent SDK) with this key.
  out.push("agent");
  if (caps?.image_input?.supported) out.push("vision");
  if ((m.max_input_tokens ?? 0) >= 500_000) out.push("long-context");
  return out;
}

/** Turns an SDK error into the codes routing understands. Never includes the key. */
export function mapError(name: string, e: unknown): Error {
  if (e instanceof Anthropic.APIError) {
    const msg = e.apiMessage ?? e.message;
    if (e.status === 401 || e.type === "authentication_error") return perr("signed_out", `${name} refused the API key`);
    if (e.status === 402 || e.type === "billing_error") return perr("usage_limit", `${name}: ${msg}`);
    if (e.errorCode === "enforced_spend_limit_reached") return perr("usage_limit", `${name}: spend limit reached`);
    if (e.status === 429 || e.status === 529) {
      const ra = Number(e.headers?.get?.("retry-after"));
      return perr("usage_limit", `${name}: ${e.status === 529 ? "overloaded" : "rate limited"}`, Number.isFinite(ra) && ra > 0 ? new Date(Date.now() + ra * 1000).toISOString() : new Date(Date.now() + 60_000).toISOString());
    }
    return new Error(`${name} answered ${e.status ?? "?"}: ${msg}`);
  }
  if (e instanceof Anthropic.APIConnectionError) return new Error(`${name} couldn't be reached: ${e.message}`);
  return e as Error;
}

export default defineProvider({
  kind: "provider",
  type: "anthropic",
  title: "Anthropic API",
  description: "Calls Claude through the Anthropic API with your API key; pay per use.",
  secrets: ["apiKey"],
  secretHelp: {
    apiKey: "An Anthropic API key, from platform.claude.com → API keys. Billed by usage, separately from any Claude subscription.",
  },
  configSchema: (z) =>
    z.object({
      baseUrl: z
        .string()
        .url({ error: "Enter a full web address, starting with https://" })
        .default("https://api.anthropic.com")
        .describe("The web address Night Shift sends requests to. Leave empty to use Anthropic's own service; change it only to go through a proxy or gateway.")
        .meta({ title: "Service address" }),
      /** Used when model routing doesn't name one. */
      model: z
        .string()
        .optional()
        .describe("Used only by a job step that names no model (Settings → AI picks a model for each job).")
        .meta({ title: "Default model", suggest: "model" }),
      maxTokens: z
        .number({ error: "Enter a number" })
        .int({ error: "Enter a whole number" })
        .positive({ error: "Enter a number above 0" })
        .default(16000)
        .describe("The longest answer the model may give to a question, in tokens (roughly three quarters of a word each). If answers get cut off, raise it.")
        .meta({ title: "Longest answer (tokens)" }),
      /** Optional effort level, for models that support it. Unset leaves the model's default. */
      effort: z
        .enum(["low", "medium", "high", "xhigh", "max"], { error: "Choose one of the listed effort levels" })
        .optional()
        .describe("How hard the model thinks before answering a question, for models that support it. More effort is slower and costs more. Leave empty to use the model's own default.")
        .meta({ title: "Effort", options: { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Maximum" } }),
      /** Retries for rate limits and overloads before routing moves on. */
      maxRetries: z
        .number({ error: "Enter a number" })
        .int({ error: "Enter a whole number" })
        .min(0, { error: "Enter 0 or more" })
        .max(5, { error: "Enter 5 or fewer" })
        .default(2)
        .describe("How many times to try a question again when Anthropic is busy or rate limited, before moving on to the next provider. From 0 to 5.")
        .meta({ title: "Retries when busy" }),
      /** Agent runs: stopped after this many minutes. */
      runTimeoutMin: z
        .number({ error: "Enter a number" })
        .positive({ error: "Enter a number of minutes above 0" })
        .default(60)
        .describe("How long an agent run may take before it is stopped, in minutes.")
        .meta({ title: "Run time limit (minutes)" }),
      /** Agent runs: most turns in one run. Unset leaves the SDK's default. */
      maxTurns: z
        .number({ error: "Enter a number" })
        .int({ error: "Enter a whole number" })
        .positive({ error: "Enter a number above 0" })
        .optional()
        .describe("The most back-and-forth steps an agent run may take before it stops. Leave empty to use the built-in default.")
        .meta({ title: "Most steps per run" }),
      /** Agent runs: a Claude Code binary to use instead of the one bundled with the Agent SDK. */
      claudePath: z
        .string()
        .optional()
        .describe("The full path to a Claude Code program to use for agent runs. Leave empty to use the copy that comes with Night Shift.")
        .meta({ title: "Claude Code program" }),
    }),
  create(ctx) {
    const cfg = ctx.config as Cfg;
    let client: Anthropic | undefined;
    let clientKey: string | undefined;
    const api = async () => {
      // Checked here so the SDK never falls back to ANTHROPIC_API_KEY or other ambient credentials.
      const key = await ctx.secret("apiKey");
      if (!key) throw perr("signed_out", `${ctx.name} needs its apiKey secret`);
      if (!client || key !== clientKey) {
        client = new Anthropic({ apiKey: key, baseURL: cfg.baseUrl.replace(/\/+$/, ""), maxRetries: cfg.maxRetries });
        clientKey = key;
      }
      return client;
    };

    const usage = (u: any): Usage =>
      u
        ? {
            inputTokens: u.input_tokens,
            outputTokens: u.output_tokens,
            cacheReadTokens: u.cache_read_input_tokens ?? undefined,
            cacheWriteTokens: u.cache_creation_input_tokens ?? undefined,
            costSource: "price",
          }
        : { costSource: "price" };

    /** The run's own environment: OS variables, this key, and a config folder of this instance's own. */
    const runEnv = async (): Promise<Record<string, string>> => {
      const key = await ctx.secret("apiKey");
      if (!key) throw perr("signed_out", `${ctx.name} needs its apiKey secret`);
      const configDir = path.join(ctx.dataDir ?? path.join(os.tmpdir(), `night-shift-anthropic-${ctx.id}`), "claude");
      fs.mkdirSync(configDir, { recursive: true });
      const e: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && ENV_KEEP.test(k)) e[k] = v;
      e.ANTHROPIC_API_KEY = key;
      e.ANTHROPIC_BASE_URL = cfg.baseUrl.replace(/\/+$/, "");
      e.CLAUDE_CONFIG_DIR = configDir;
      return e;
    };

    function classify(text: string, typed?: string, resetsAt?: string): Error | null {
      const code = typed ? TYPED[typed] : undefined;
      if (code === "signed_out") return perr("signed_out", `${ctx.name} refused the API key: ${text.slice(0, 200)}`);
      if (code === "usage_limit") return perr("usage_limit", `${ctx.name}: ${typed}${text ? `: ${text.slice(0, 200)}` : ""}`, resetsAt ?? new Date(Date.now() + 60_000).toISOString());
      if (SIGNED_OUT.test(text)) return perr("signed_out", `${ctx.name} refused the API key: ${text.slice(0, 200)}`);
      if (LIMITED.test(text)) return perr("usage_limit", `${ctx.name}: ${text.slice(0, 200)}`, resetsAt ?? new Date(Date.now() + 60_000).toISOString());
      return null;
    }

    async function runOnce(req: ProviderRunRequest, env: Record<string, string>, resume: boolean): Promise<RunResult & { missingSession?: boolean }> {
      const query = await loadQuery();
      const model = req.model ?? cfg.model;
      const ac = new AbortController();
      let timedOut = false;
      const onAbort = () => ac.abort();
      if (req.signal.aborted) ac.abort();
      req.signal.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        timedOut = true;
        ac.abort();
      }, cfg.runTimeoutMin * 60_000);
      const options: Record<string, unknown> = {
        cwd: req.cwd,
        ...(model ? { model } : {}),
        ...(resume ? { resume: req.sessionId } : { sessionId: req.sessionId }),
        systemPrompt: { type: "preset", preset: "claude_code", ...(req.system ? { append: req.system } : {}) },
        tools: [...new Set(req.tools.map((t) => t.replace(/\(.*$/, "")))],
        allowedTools: req.allowedTools,
        disallowedTools: req.deniedTools ?? [],
        permissionMode: "dontAsk",
        settingSources: [],
        mcpServers: Object.fromEntries(Object.entries(req.mcpServers).map(([k, v]) => [k, { type: "stdio", ...v }])),
        abortController: ac,
        env,
        ...(cfg.maxTurns ? { maxTurns: cfg.maxTurns } : {}),
        ...((cfg.claudePath ?? bundledBinary()) ? { pathToClaudeCodeExecutable: cfg.claudePath ?? bundledBinary() } : {}),
      };
      if (req.dryRun) {
        const ro = new Set(["Read", "Glob", "Grep", "LS", "WebSearch", "WebFetch"]);
        options.tools = (options.tools as string[]).filter((t) => ro.has(t));
        options.allowedTools = req.allowedTools.filter((t) => !/^[A-Z]/.test(t) || ro.has(t.replace(/\(.*$/, "")));
      }
      fs.mkdirSync(path.dirname(req.transcriptPath), { recursive: true });
      const out = fs.createWriteStream(req.transcriptPath, { flags: "a" });
      const turns = new Map<string, any>();
      let result: any = null;
      let sessionId: string | undefined;
      let seenModel: string | undefined;
      let limited: { resetsAt?: string } | null = null;
      let apiError: string | undefined;
      let mcpError: string | undefined;
      let thrown: unknown;
      try {
        for await (const m of query({ prompt: req.prompt, options })) {
          out.write(JSON.stringify(m) + "\n");
          for (const x of eventsOf(m)) req.onEvent(x);
          if (m.type === "system" && m.subtype === "init") {
            sessionId = m.session_id;
            seenModel = m.model;
            const bad = (m.mcp_servers ?? []).filter((s: { name: string; status: string }) => req.mcpServers[s.name] && s.status !== "connected");
            if (bad.length) {
              mcpError = `MCP servers didn't connect: ${bad.map((s: any) => `${s.name} (${s.status})`).join(", ")}`;
              ac.abort();
            }
          }
          if (m.type === "assistant") {
            // A later message without an error means the run got past it (e.g. a retried overload).
            apiError = m.error ? String(m.error) : undefined;
            if (m.message?.usage) {
              turns.set(String(m.message.id ?? turns.size), m.message.usage);
              const sum = (k: string) => [...turns.values()].reduce((n, u) => n + (Number(u?.[k]) || 0), 0);
              req.onEvent({ type: "usage", usage: { inputTokens: sum("input_tokens"), outputTokens: sum("output_tokens"), cacheReadTokens: sum("cache_read_input_tokens"), cacheWriteTokens: sum("cache_creation_input_tokens"), costSource: "vendor" } });
            }
          }
          if (m.type === "rate_limit_event" && m.rate_limit_info?.status === "rejected")
            limited = { resetsAt: m.rate_limit_info.resetsAt ? new Date(m.rate_limit_info.resetsAt * 1000).toISOString() : undefined };
          if (m.type === "result") result = m;
        }
      } catch (e) {
        thrown = e;
      } finally {
        clearTimeout(timer);
        req.signal.removeEventListener("abort", onAbort);
        out.write(JSON.stringify({ type: "nightshift_exit", error: thrown ? String((thrown as Error).message ?? thrown).slice(0, 2000) : undefined }) + "\n");
        await new Promise<void>((r) => out.end(r));
      }
      if (req.signal.aborted) throw perr("aborted", "The run was stopped.");
      if (timedOut) throw new Error(`The run took longer than ${cfg.runTimeoutMin} minutes and was stopped`);
      const why = [mcpError, apiError, thrown ? String((thrown as Error).message ?? thrown) : "", ...(result?.errors ?? []), result?.is_error ? String(result?.result ?? "") : ""].filter(Boolean).join("; ");
      if (resume && !result?.session_id && /no conversation found|session .* not found/i.test(why)) return { text: "", missingSession: true };
      const succeeded = !!result && !result.is_error && result.subtype === "success" && !apiError && !mcpError && !thrown;
      // A rejected request the SDK retried past doesn't undo a finished run.
      if (limited && !succeeded) throw perr("usage_limit", `${ctx.name} is rate limited${limited.resetsAt ? ` until ${limited.resetsAt}` : ""}.`, limited.resetsAt);
      if (!succeeded) throw classify(why, apiError) ?? new Error(`${ctx.name}: ${why.slice(0, 300) || "the run ended without a result"}`);
      const mu = Object.values(result.modelUsage ?? {}) as any[];
      const total = (k: string, alt: string) => (mu.length ? mu.reduce((n, u) => n + (Number(u?.[k]) || 0), 0) : Number(result.usage?.[alt]) || 0);
      return {
        text: String(result.result ?? ""),
        sessionId: result.session_id ?? sessionId,
        model: Object.keys(result.modelUsage ?? {})[0] ?? seenModel ?? model,
        usage: {
          inputTokens: total("inputTokens", "input_tokens"),
          outputTokens: total("outputTokens", "output_tokens"),
          cacheReadTokens: total("cacheReadInputTokens", "cache_read_input_tokens"),
          cacheWriteTokens: total("cacheCreationInputTokens", "cache_creation_input_tokens"),
          ...(typeof result.total_cost_usd === "number" ? { costUsd: result.total_cost_usd, costSource: "vendor" as const } : { costSource: "price" as const }),
        },
      };
    }

    return {
      eventsOf,
      sessionScope: () => `anthropic-agent:${ctx.id}`,

      async run(req) {
        const env = await runEnv();
        const first = await runOnce(req, env, req.resume);
        if (first.missingSession) {
          ctx.log(`session ${req.sessionId} wasn't found; starting it fresh`);
          const { missingSession: _m, ...r } = await runOnce(req, env, false);
          return r;
        }
        const { missingSession: _m, ...r } = first;
        return r;
      },

      canAsk: (jsonSchema) => apiSchema(jsonSchema) !== undefined,

      async ask(req) {
        const model = req.model ?? cfg.model;
        if (!model) throw new Error(`${ctx.name} has no model chosen; pick one on the Models page`);
        const schema = apiSchema(req.jsonSchema);
        if (!schema) throw new Error(`${ctx.name} can't answer with this schema (it has an open map)`);
        const c = await api();
        let r: Anthropic.Message;
        try {
          r = await c.messages.create({
            model,
            max_tokens: cfg.maxTokens,
            ...(req.system ? { system: req.system } : {}),
            messages: [{ role: "user", content: req.prompt }],
            output_config: { format: { type: "json_schema", schema }, ...(cfg.effort ? { effort: cfg.effort } : {}) },
          } as Anthropic.MessageCreateParamsNonStreaming);
        } catch (e) {
          throw mapError(ctx.name, e);
        }
        if (r.stop_reason === "refusal") {
          const why = (r as any).stop_details?.explanation;
          throw new Error(`${ctx.name} refused${why ? `: ${why}` : ""}`);
        }
        if (r.stop_reason === "max_tokens") throw new Error(`${ctx.name}'s answer was cut off at ${cfg.maxTokens} tokens; raise maxTokens`);
        const text = r.content.map((b: any) => (b.type === "text" ? b.text : "")).join("");
        if (!text) throw new Error(`${ctx.name} gave no answer`);
        let value: unknown;
        try {
          value = JSON.parse(text);
        } catch {
          throw new Error(`${ctx.name}'s answer wasn't JSON`);
        }
        return { value, model: r.model ?? model, usage: usage(r.usage) };
      },

      async listModels(): Promise<ModelInfo[]> {
        const c = await api();
        const out: ModelInfo[] = [];
        try {
          for await (const m of c.models.list({ limit: 100 })) {
            if ((m as any).lifecycle === "retired") continue;
            out.push({
              id: m.id,
              title: m.display_name,
              capabilities: capabilitiesOf(m as any),
              released: m.created_at && !m.created_at.startsWith("1970") ? m.created_at.slice(0, 10) : undefined,
              ...((m as any).lifecycle === "deprecated" ? { description: "Deprecated by Anthropic" } : {}),
            });
          }
        } catch (e) {
          throw mapError(ctx.name, e);
        }
        const read = await readAnthropicPrices(ctx.log);
        return withClaudePrices(out, read ?? ANTHROPIC_PRICES_COPY, read ? "vendor" : "built-in");
      },

      async status() {
        try {
          const c = await api();
          const page = await c.models.list({ limit: 1 });
          return { ok: true, detail: page.data.length ? "API key accepted" : "no models listed" };
        } catch (e) {
          const err = mapError(ctx.name, e) as Error & { code?: string };
          return { ok: false, detail: err.message };
        }
      },
    };
  },
});
