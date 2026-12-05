import Anthropic from "@anthropic-ai/sdk";
import { defineProvider, type Capability, type ModelInfo, type Usage } from "../sdk/index.js";
import { perr } from "./http.js";

/**
 * Anthropic by API key: structured answers through the Messages API (`output_config.format`
 * json_schema) and the model list, with its capabilities, from the Models API. No model ids are
 * built in: the model comes from model routing or this instance's settings.
 *
 * Agent runs aren't offered: workers that need tools use a provider with `run` (Claude Code, which
 * can also use an API key).
 */

interface Cfg {
  baseUrl: string;
  model?: string;
  maxTokens: number;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  maxRetries: number;
}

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
  secrets: ["apiKey"],
  secretHelp: {
    apiKey: "An Anthropic API key, from platform.claude.com → API keys. Billed by usage, separately from any Claude subscription.",
  },
  configSchema: (z) =>
    z.object({
      baseUrl: z.string().url().default("https://api.anthropic.com"),
      /** Used when model routing doesn't name one. */
      model: z.string().optional(),
      maxTokens: z.number().int().positive().default(16000),
      /** Optional effort level, for models that support it. Unset leaves the model's default. */
      effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
      /** Retries for rate limits and overloads before routing moves on. */
      maxRetries: z.number().int().min(0).max(5).default(2),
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

    return {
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
        return out;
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
