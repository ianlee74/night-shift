import { defineProvider, type Capability, type ModelInfo, type Usage } from "../sdk/index.js";
import { billed, callJson } from "./http.js";

/**
 * OpenAI by API key: structured answers through the Responses API (`text.format` json_schema),
 * images through the Images API, and the model list from GET /models. No model ids are built in:
 * the model comes from model routing or this instance's settings.
 *
 * Agent runs aren't offered: workers that need tools use a provider with `run`.
 */

interface Cfg {
  baseUrl: string;
  organization?: string;
  model?: string;
  imageModel?: string;
}

/** Strict structured output needs every object closed and every property required. */
export function strictable(s: any): boolean {
  if (!s || typeof s !== "object") return true;
  if (Array.isArray(s)) return s.every(strictable);
  if (s.type === "object" || s.properties) {
    const props = Object.keys(s.properties ?? {});
    if (s.additionalProperties !== false) return false;
    const req = new Set<string>(s.required ?? []);
    if (!props.every((p) => req.has(p))) return false;
  }
  return Object.values(s).every((v) => typeof v !== "object" || strictable(v));
}

const NOT_TEXT = /embedding|tts|whisper|transcribe|moderation|audio|realtime|search-preview|davinci|babbage/i;

export function capabilitiesOf(id: string): Capability[] {
  if (/image/i.test(id)) return ["image-generation"];
  if (NOT_TEXT.test(id)) return [];
  return ["ask"];
}

export default defineProvider({
  kind: "provider",
  type: "openai",
  title: "OpenAI",
  description: "OpenAI models by API key, for structured answers and images (not agent runs); pay per use.",
  secrets: ["apiKey"],
  secretHelp: {
    apiKey: "An OpenAI API key, from platform.openai.com → API keys.",
  },
  configSchema: (z) =>
    z.object({
      baseUrl: z
        .string()
        .url({ error: "Enter a full web address, starting with https://" })
        .default("https://api.openai.com/v1")
        .describe("The web address Night Shift sends requests to. Leave empty to use OpenAI's own service; change it only to go through a proxy or a compatible service.")
        .meta({ title: "Service address" }),
      organization: z
        .string()
        .optional()
        .describe("The OpenAI organization to bill, if your account belongs to more than one. Leave empty to use your account's default organization.")
        .meta({ title: "Organization" }),
      /** Used when model routing doesn't name one. */
      model: z
        .string()
        .optional()
        .describe("Used only for questions by a job step that names no model (Settings → AI picks a model for each job).")
        .meta({ title: "Default model", suggest: "model" }),
      imageModel: z
        .string()
        .optional()
        .describe("Used only for images by a job step that names no model (Settings → AI picks a model for each job).")
        .meta({ title: "Default image model", suggest: "model" }),
    }),
  create(ctx) {
    const cfg = ctx.config as Cfg;
    const base = cfg.baseUrl.replace(/\/+$/, "");
    const api = async <T>(p: string, body?: unknown, signal?: AbortSignal) =>
      callJson<T>({
        name: ctx.name,
        url: base + p,
        key: await ctx.secret("apiKey"),
        body,
        signal,
        headers: cfg.organization ? { "openai-organization": cfg.organization } : undefined,
        log: ctx.log,
        explain: (status, b) => {
          const err = b?.error;
          if (!err) return undefined;
          if (status === 429 && (err.code === "insufficient_quota" || err.type === "insufficient_quota")) return { message: err.message ?? "out of credits", code: "usage_limit" };
          if (err.code === "invalid_api_key") return { message: err.message ?? "invalid API key", code: "signed_out" };
          return { message: String(err.message ?? err.code ?? "error") };
        },
      });

    /** Input tokens include the cached ones, which have their own price. */
    const usage = (u: any): Usage | undefined =>
      u
        ? {
            inputTokens: typeof u.input_tokens === "number" ? Math.max(0, u.input_tokens - (u.input_tokens_details?.cached_tokens ?? 0)) : undefined,
            outputTokens: u.output_tokens,
            cacheReadTokens: u.input_tokens_details?.cached_tokens,
          }
        : undefined;

    return {
      async ask(req) {
        const model = req.model ?? cfg.model;
        if (!model) throw new Error(`${ctx.name} has no model chosen; pick one on the Models page`);
        const { $schema: _drop, ...schema } = req.jsonSchema as Record<string, unknown>;
        const r = await api<any>("/responses", {
          model,
          input: [...(req.system ? [{ role: "system", content: req.system }] : []), { role: "user", content: req.prompt }],
          text: { format: { type: "json_schema", name: "answer", schema, strict: strictable(schema) } },
        }, req.signal);
        // Whatever comes of it from here, the call was made: a failure says what it used.
        const failed = (why: string) => billed(new Error(why), { ...usage(r?.usage), costSource: "price" }, r?.model ?? model);
        let text = typeof r?.output_text === "string" ? r.output_text : "";
        if (!text) {
          for (const item of r?.output ?? []) {
            if (item?.type !== "message") continue;
            for (const c of item.content ?? []) {
              if (c?.type === "refusal") throw failed(`${ctx.name} refused: ${c.refusal ?? "no reason given"}`);
              if (c?.type === "output_text") text += c.text ?? "";
            }
          }
        }
        if (!text) throw failed(`${ctx.name} gave no answer${r?.status && r.status !== "completed" ? ` (status ${r.status})` : ""}`);
        let value: unknown;
        try {
          value = JSON.parse(text);
        } catch {
          throw failed(`${ctx.name}'s answer wasn't JSON`);
        }
        return { value, model: r.model ?? model, usage: { ...usage(r.usage), costSource: "price" } };
      },

      async generateImage(req) {
        const model = req.model ?? cfg.imageModel;
        if (!model) throw new Error(`${ctx.name} has no image model chosen; pick one on the Models page`);
        const format = req.format ?? "png";
        const r = await api<any>("/images/generations", {
          model,
          prompt: req.prompt,
          n: req.n ?? 1,
          ...(req.size ? { size: req.size } : {}),
          ...(req.quality ? { quality: req.quality } : {}),
          output_format: format,
        }, req.signal);
        const images = (r?.data ?? []).filter((d: any) => typeof d?.b64_json === "string").map((d: any) => ({ base64: d.b64_json as string, mime: `image/${format}` }));
        if (!images.length) throw billed(new Error(`${ctx.name} returned no image`), { ...usage(r?.usage), costSource: "price" }, model);
        return { images, model, usage: { ...usage(r.usage), images: images.length, costSource: "price" } };
      },

      async listModels(): Promise<ModelInfo[]> {
        const r = await api<any>("/models");
        return (r?.data ?? [])
          .filter((m: any) => typeof m?.id === "string")
          .map((m: any) => ({ id: m.id, capabilities: capabilitiesOf(m.id), released: m.created ? new Date(m.created * 1000).toISOString().slice(0, 10) : undefined }));
      },

      async status() {
        try {
          const r = await api<any>("/models");
          return { ok: true, detail: `${(r?.data ?? []).length} models available` };
        } catch (e) {
          return { ok: false, detail: (e as Error).message };
        }
      },
    };
  },
});
