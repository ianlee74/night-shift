import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { retryAfter } from "../connectors/http.js";
import { defineProvider, type Capability, type ModelInfo, type ProviderRunRequest, type RunResult, type Usage } from "../sdk/index.js";
import { childEnv } from "./child-env.js";
import { runAgent } from "./child.js";
import { agentCall, agentEnv, apiDown, CLAUDE_ENV, eventsOf, homeOf, limitOf, mainModel, passEnvField, resultProblem } from "./claude-code.js";
import { billed, notOk, pause, perr } from "./http.js";
import { ANTHROPIC_PRICES_COPY, readAnthropicPrices, withClaudePrices } from "./price-pages.js";
import { checkPrograms, findClaude, installText, programInfo, resolveEnv } from "./programs.js";

export { withClaudePrices };

/**
 * Anthropic by API key: structured answers through the Messages API (`output_config.format`
 * json_schema) and the model list, with its capabilities, from the Models API, both over plain
 * HTTP. No model ids are built in: the model comes from model routing or this instance's settings.
 *
 * Agent runs (`run`) start the user's own Claude Code program (`claude -p`, stream-json) with the
 * same key and nothing else: no settings files (`--setting-sources ""`), no stored sign-in (it gets
 * a config folder of this instance's own), an allow-list of Night Shift's own environment
 * (child-env.ts) with the project's variables, and only the run's tools, permission rules and MCP
 * servers. Claude Code accounts start runs the same way (`agentCall`). Calls that would ask for permission are refused.
 * Night Shift ships no Claude Code; without one, a run fails with install steps.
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
  passEnv?: string[];
}

/** The parts of a Messages API answer used here. */
interface MessageReply {
  model?: string;
  content: { type: string; text?: string }[];
  stop_reason?: string | null;
  stop_details?: { explanation?: string } | null;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
}

/** One page of the Models API's list. */
interface ModelsPage {
  data?: { id: string; display_name: string; created_at?: string; lifecycle?: string; max_input_tokens?: number | null; capabilities?: any }[];
  has_more?: boolean;
  last_id?: string | null;
}

/** Never passed on from Night Shift's environment: this account's key, address and folder decide where calls go. */
const NEVER_PASS = /^(ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL)|CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_USE_(?!POWERSHELL)\w+)$/i;

/** Claude Code's typed assistant errors that routing reacts to; the rest are plain errors. */
const TYPED: Record<string, "signed_out" | "usage_limit"> = { authentication_failed: "signed_out", billing_error: "usage_limit", rate_limit: "usage_limit", overloaded: "usage_limit" };
/** Fallback for errors Claude Code reports as text (e.g. the process exiting). */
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
  // Every chat model can drive an agent run (through Claude Code) with this key.
  out.push("agent");
  if (caps?.image_input?.supported) out.push("vision");
  if ((m.max_input_tokens ?? 0) >= 500_000) out.push("long-context");
  return out;
}

/** What the HTTP helper throws for an answer that wasn't a success, or for no answer at all (`status` 0). */
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly errorType?: string,
    readonly errorCode?: string,
    readonly retryAfterHeader?: string | null,
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
  }
}

/** Turns the HTTP helper's error into the codes routing understands. Never includes the key. */
export function mapError(name: string, e: unknown): Error {
  if (e instanceof ApiFailure) {
    if (e.status === 0) return new Error(`${name} couldn't be reached: ${e.message}`, { cause: e.cause });
    const msg = e.message;
    if (e.status === 401 || e.errorType === "authentication_error") return perr("signed_out", `${name} refused the API key`);
    if (e.status === 402 || e.errorType === "billing_error") return perr("usage_limit", `${name}: ${msg}`);
    if (e.errorCode === "enforced_spend_limit_reached") return perr("usage_limit", `${name}: spend limit reached`);
    if (e.status === 429 || e.status === 529) {
      const ra = retryAfter(e.retryAfterHeader ?? null, 0);
      return perr("usage_limit", `${name}: ${e.status === 529 ? "overloaded" : "rate limited"}`, new Date(Date.now() + (ra > 0 ? ra : 60) * 1000).toISOString());
    }
    return Object.assign(new Error(`${name} answered ${e.status}: ${msg}`), { status: e.status });
  }
  return e as Error;
}

const RETRY_STATUS = new Set([408, 409, 429, 529]);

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
      /** Agent runs: most turns in one run. Unset leaves Claude Code's default. */
      maxTurns: z
        .number({ error: "Enter a number" })
        .int({ error: "Enter a whole number" })
        .positive({ error: "Enter a number above 0" })
        .optional()
        .describe("The most back-and-forth steps an agent run may take before it stops. Leave empty to use the built-in default.")
        .meta({ title: "Most steps per run" }),
      /** Agent runs: the Claude Code program to use instead of the one found on this computer. */
      claudePath: z
        .string()
        .optional()
        .describe("The full path to the Claude Code program for agent runs. Leave empty to use the newest Claude Code on this computer, including the Claude desktop app's own copy.")
        .meta({ title: "Claude Code program" }),
      passEnv: passEnvField(z),
    }),
  create(ctx) {
    const cfg = ctx.config as Cfg;
    /**
     * One call to the API over plain HTTP. The key comes only from this instance's secret (never
     * the environment). Network errors and 408/409/429/5xx/529 are retried up to `maxRetries`
     * times, after `retry-after` (at most a minute) or an exponential wait. A question that timed out
     * isn't asked again: Anthropic may have answered it, and billed it. Throws `ApiFailure`
     * (`mapError` turns it into routing codes); the key is never logged or put in a message.
     */
    const call = async <T>(urlPath: string, o: { method: "GET" | "POST"; body?: unknown; timeoutMs: number; signal?: AbortSignal }): Promise<T> => {
      const key = await ctx.secret("apiKey");
      if (!key) throw perr("signed_out", `${ctx.name} needs its apiKey secret`);
      const url = `${cfg.baseUrl.replace(/\/+$/, "")}${urlPath}`;
      for (let attempt = 0; ; attempt++) {
        o.signal?.throwIfAborted();
        const backoff = () => Math.min(0.5 * 2 ** attempt, 8) * (0.75 + Math.random() * 0.5);
        let res: Response;
        let text: string;
        try {
          res = await fetch(url, {
            method: o.method,
            headers: { "x-api-key": key, "anthropic-version": "2023-06-01", accept: "application/json", ...(o.body !== undefined ? { "content-type": "application/json" } : {}) },
            ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
            signal: AbortSignal.any([AbortSignal.timeout(o.timeoutMs), ...(o.signal ? [o.signal] : [])]),
          });
          text = await res.text();
        } catch (e) {
          if (o.signal?.aborted) throw e;
          const timedOut = (e as Error).name === "TimeoutError";
          if (attempt < cfg.maxRetries && !(timedOut && o.method === "POST")) {
            const wait = backoff();
            ctx.log(`couldn't reach the service; trying again in ${wait.toFixed(1)}s`);
            await pause(wait * 1000, o.signal);
            continue;
          }
          const why = timedOut ? `no answer within ${Math.round(o.timeoutMs / 60_000)} minutes` : String((e as Error).cause && ((e as any).cause.code ?? (e as any).cause.message) || (e as Error).message);
          throw new ApiFailure(0, why, undefined, undefined, undefined, e);
        }
        let body: any;
        try {
          body = text ? JSON.parse(text) : undefined;
        } catch {
          /* not JSON */
        }
        if (res.ok) return body as T;
        const status = res.status;
        const ra = res.headers.get("retry-after");
        if ((RETRY_STATUS.has(status) || status >= 500) && attempt < cfg.maxRetries) {
          const wait = ra !== null ? Math.min(retryAfter(ra, backoff()), 60) : backoff();
          ctx.log(`${status === 429 ? "rate limited" : `answered ${status}`}; trying again in ${wait.toFixed(1)}s`);
          await pause(wait * 1000, o.signal);
          continue;
        }
        const err = body?.error;
        throw new ApiFailure(status, typeof err?.message === "string" ? err.message : text.slice(0, 300), err?.type, err?.details?.error_code, ra);
      }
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

    /** An agent run's environment: what programs here need, this key, and a config folder of this instance's own. */
    const runEnv = async (): Promise<Record<string, string>> => {
      const key = await ctx.secret("apiKey");
      if (!key) throw perr("signed_out", `${ctx.name} needs its apiKey secret`);
      const configDir = path.join(ctx.dataDir ?? path.join(os.tmpdir(), `night-shift-anthropic-${ctx.id}`), "claude");
      fs.mkdirSync(configDir, { recursive: true });
      const e = childEnv({ also: CLAUDE_ENV, pass: cfg.passEnv, never: NEVER_PASS });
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
      if (typed === "server_error" || apiDown(text)) return perr("unavailable", `${ctx.name}: ${text.slice(0, 300) || "server error"}`);
      return null;
    }

    async function runOnce(req: ProviderRunRequest, env: Record<string, string>, resume: boolean): Promise<RunResult & { missingSession?: boolean }> {
      const model = req.model ?? cfg.model;
      // The user's own Claude Code: the configured path, else the one found on this computer.
      const [file, ...pre] = cfg.claudePath ? [cfg.claudePath] : await findClaude(resolveEnv());
      const { args, files } = agentCall(req, resume, { model, maxTurns: cfg.maxTurns, home: homeOf(ctx.dataDir), account: env.CLAUDE_CONFIG_DIR });

      const turns = new Map<string, any>();
      let result: any = null;
      let sessionId: string | undefined;
      let seenModel: string | undefined;
      let limited = null as { resetsAt?: string } | null;
      let apiError: string | undefined;
      let mcpError: string | undefined;
      const o = await runAgent({
        file: file!,
        args: [...pre, ...args],
        req,
        env,
        timeoutMs: cfg.runTimeoutMin * 60_000,
        files,
        log: ctx.log,
        onLine: (m, kill) => {
          for (const x of eventsOf(m)) req.onEvent(x);
          if (m.type === "system" && m.subtype === "init") {
            sessionId = m.session_id;
            seenModel = m.model;
            const bad = (m.mcp_servers ?? []).filter((s: { name: string; status: string }) => req.mcpServers[s.name] && s.status !== "connected");
            if (bad.length) {
              mcpError = `MCP servers didn't connect: ${bad.map((s: any) => `${s.name} (${s.status})`).join(", ")}`;
              kill();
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
          if (m.type === "rate_limit_event") {
            try {
              const w = limitOf(m.rate_limit_info);
              if (w) req.onEvent({ type: "limits", limits: [w] });
            } catch {
              // a bad field must never break a run
            }
            if (m.rate_limit_info?.status === "rejected") limited = { resetsAt: m.rate_limit_info.resetsAt ? new Date(m.rate_limit_info.resetsAt * 1000).toISOString() : undefined };
          }
          if (m.type === "result") result = m;
        },
      });
      const mu = Object.values(result?.modelUsage ?? {}) as any[];
      const total = (k: string, alt: string) => (mu.length ? mu.reduce((n, u) => n + (Number(u?.[k]) || 0), 0) : Number(result?.usage?.[alt]) || 0);
      const used = mainModel(result?.modelUsage, model) ?? seenModel ?? model;
      const spent: Usage = {
        inputTokens: total("inputTokens", "input_tokens"),
        outputTokens: total("outputTokens", "output_tokens"),
        cacheReadTokens: total("cacheReadInputTokens", "cache_read_input_tokens"),
        cacheWriteTokens: total("cacheCreationInputTokens", "cache_creation_input_tokens"),
        ...(typeof result?.total_cost_usd === "number" ? { costUsd: result.total_cost_usd, costSource: "vendor" as const } : { costSource: "price" as const }),
      };
      const failed = (e: Error) => (result?.usage || mu.length ? billed(e, spent, used) : e);
      if (o.aborted || req.signal.aborted) throw failed(perr("aborted", "The run was stopped."));
      if (o.timedOut) throw failed(new Error(`The run took longer than ${cfg.runTimeoutMin} minutes and was stopped`));
      // Not a sign-in problem, so no code: only this run fails, and asks over the API still work.
      if (o.code === 127 && !result) throw new Error(`Agent runs on ${ctx.name} need Claude Code on this computer. Install it: ${installText("claude-code")}. Or set **Claude Code program**.`);
      const exitText = result ? "" : o.stderr.trim();
      const why = [mcpError, apiError, exitText, result ? resultProblem(result) : ""].filter(Boolean).join("; ");
      const succeeded = !!result && !result.is_error && result.subtype === "success" && !apiError && !mcpError;
      if (resume && !succeeded && /no conversation found|session .* not found/i.test(why)) return { text: "", missingSession: true };
      // A rejected request Claude Code retried past doesn't undo a finished run.
      if (limited && !succeeded) throw failed(perr("usage_limit", `${ctx.name} is rate limited${limited.resetsAt ? ` until ${limited.resetsAt}` : ""}.`, limited.resetsAt));
      if (!succeeded) throw failed(classify(why, apiError) ?? new Error(`${ctx.name}: ${why.slice(0, 300) || "the run ended without a result"}`));
      return {
        text: String(result.result ?? ""),
        sessionId: result.session_id ?? sessionId,
        model: used,
        usage: spent,
      };
    }

    return {
      eventsOf,
      sessionScope: () => `anthropic-agent:${ctx.id}`,

      async run(req) {
        const env = agentEnv(await runEnv(), req, ctx.log);
        const first = await runOnce(req, env, req.resume);
        if (first.missingSession) {
          ctx.log(`session ${req.sessionId} wasn't found; starting it fresh`);
          const { missingSession: _m, ...r } = await runOnce({ ...req, prompt: req.freshPrompt ?? req.prompt }, env, false);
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
        let r: MessageReply;
        try {
          r = await call<MessageReply>("/v1/messages", {
            method: "POST",
            timeoutMs: 600_000,
            signal: req.signal,
            body: {
              model,
              max_tokens: cfg.maxTokens,
              ...(req.system ? { system: req.system } : {}),
              messages: [{ role: "user", content: req.prompt }],
              output_config: { format: { type: "json_schema", schema }, ...(cfg.effort ? { effort: cfg.effort } : {}) },
            },
          });
        } catch (e) {
          throw mapError(ctx.name, e);
        }
        // Whatever comes of it from here, the call was made: a failure says what it used.
        const failed = (why: string) => billed(new Error(why), usage(r.usage), r.model ?? model);
        if (r.stop_reason === "refusal") {
          const why = (r as any).stop_details?.explanation;
          throw failed(`${ctx.name} refused${why ? `: ${why}` : ""}`);
        }
        if (r.stop_reason === "max_tokens") throw failed(`${ctx.name}'s answer was cut off at ${cfg.maxTokens} tokens; raise **Longest answer (tokens)**`);
        const text = r.content.map((b: any) => (b.type === "text" ? b.text : "")).join("");
        if (!text) throw failed(`${ctx.name} gave no answer`);
        let value: unknown;
        try {
          value = JSON.parse(text);
        } catch {
          throw failed(`${ctx.name}'s answer wasn't JSON`);
        }
        return { value, model: r.model ?? model, usage: usage(r.usage) };
      },

      async listModels(): Promise<ModelInfo[]> {
        const out: ModelInfo[] = [];
        try {
          let after: string | undefined;
          for (let pages = 0; pages < 50; pages++) {
            const page = await call<ModelsPage>(`/v1/models?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ""}`, { method: "GET", timeoutMs: 60_000 });
            for (const m of page.data ?? []) {
              if (m.lifecycle === "retired") continue;
              out.push({
                id: m.id,
                title: m.display_name,
                capabilities: capabilitiesOf(m),
                released: m.created_at && !m.created_at.startsWith("1970") ? m.created_at.slice(0, 10) : undefined,
                ...(m.lifecycle === "deprecated" ? { description: "Deprecated by Anthropic" } : {}),
              });
            }
            if (!page.has_more || !page.last_id) break;
            after = page.last_id;
          }
        } catch (e) {
          throw mapError(ctx.name, e);
        }
        const read = await readAnthropicPrices(ctx.log);
        return withClaudePrices(out, read ?? ANTHROPIC_PRICES_COPY, read ? "vendor" : "built-in");
      },

      async status() {
        try {
          const page = await call<ModelsPage>("/v1/models?limit=1", { method: "GET", timeoutMs: 60_000 });
          if (!page.data?.length) return { ok: true, detail: "no models listed" };
          const [cc] = await checkPrograms({ only: ["claude-code"] });
          return { ok: true, detail: cc?.found ? "API key accepted" : `API key accepted; agent runs need Claude Code, which isn't installed (${programInfo("claude-code").installUrl})` };
        } catch (e) {
          return notOk(mapError(ctx.name, e));
        }
      },
    };
  },
});
