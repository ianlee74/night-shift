import { defineProvider, type Capability, type ImageResult, type ModelInfo, type ProviderError, type Usage } from "../sdk/index.js";
import { billed, callJson } from "./http.js";
import { GEMINI_PRICES_COPY, readGeminiPrices, withGeminiPrices } from "./price-pages.js";

/**
 * Google Gemini by API key, over plain HTTP: structured answers and images through the Gemini API's
 * `generateContent`, and the model list from GET /models. No model ids are built in: the model comes
 * from model routing or this instance's settings. Prices come from Google's price page, or a copy of
 * it when it can't be read.
 *
 * Agent runs aren't offered: workers that need tools use a provider with `run`.
 */

interface Cfg {
  baseUrl: string;
  model?: string;
  imageModel?: string;
}

/** The parts of a `generateContent` answer used here. */
interface Reply {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean; inlineData?: { mimeType?: string; data?: string } }[] }; finishReason?: string; finishMessage?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; cachedContentTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  modelVersion?: string;
}

interface ListedModel {
  name: string;
  displayName?: string;
  description?: string;
  inputTokenLimit?: number;
  supportedGenerationMethods?: string[];
}

const KEEP = new Set(["type", "title", "description", "properties", "required", "additionalProperties", "enum", "format", "minimum", "maximum", "items", "prefixItems", "minItems", "maxItems", "anyOf", "oneOf", "$ref", "$defs"]);
const FORMATS = new Set(["date-time", "date", "time"]);

/**
 * The schema with only the keywords Gemini's structured output knows (Night Shift still validates
 * the answer against the full one). `const` becomes a one-value `enum`; the safe-integer bounds zod
 * puts on every whole number are dropped.
 */
export function geminiSchema(s: any): any {
  if (!s || typeof s !== "object" || Array.isArray(s)) return s;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries<any>(s)) {
    if (k === "const") {
      if (v === null) out.type = "null";
      else out.enum = [v];
    } else if (!KEEP.has(k)) continue;
    else if (k === "properties" || k === "$defs") out[k] = Object.fromEntries(Object.entries(v).map(([n, p]) => [n, geminiSchema(p)]));
    else if (k === "anyOf" || k === "oneOf" || k === "prefixItems") out[k] = v.map(geminiSchema);
    else if (k === "items" || k === "additionalProperties") out[k] = geminiSchema(v);
    else if (k === "format" && !FORMATS.has(v)) continue;
    else if ((k === "minimum" || k === "maximum") && Math.abs(v) >= Number.MAX_SAFE_INTEGER) continue;
    else out[k] = v;
  }
  return out;
}

const IMAGE = /image|banana/i;
/** Models that `generateContent` lists but that don't write text answers (speech, live audio, video…). */
const NOT_TEXT = /tts|audio|live|transcribe|omni|embedding|decision/i;

export function capabilitiesOf(m: { id: string; inputTokenLimit?: number }): Capability[] {
  if (IMAGE.test(m.id)) return ["image-generation"];
  if (NOT_TEXT.test(m.id)) return [];
  return ["ask", ...(m.id.startsWith("gemini-") ? (["vision"] as const) : []), ...((m.inputTokenLimit ?? 0) >= 500_000 ? (["long-context"] as const) : [])];
}

/** When Google's daily quotas start again: the next midnight in Pacific time. */
export function nextPacificMidnight(now: number): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" }).formatToParts(now);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return new Date(now + (86_400 - n("hour") * 3600 - n("minute") * 60 - n("second")) * 1000).toISOString();
}

/**
 * What a Gemini API error means to routing: a refused key, a used-up quota or credit, or only a
 * message. A 403 counts as a refused key only when it's about the key itself (blocked, restricted, or
 * its service turned off); a model or feature the key may not use fails just that call.
 */
export function explainError(status: number, body: any, now = Date.now()): { message: string; code?: ProviderError["code"]; resetsAt?: string; waitS?: number } | undefined {
  const err = body?.error;
  if (!err) return undefined;
  const message = String(err.message ?? err.status ?? err.code ?? "error");
  const details: any[] = Array.isArray(err.details) ? err.details : [];
  const reasons = details.map((d) => String(d?.reason ?? ""));
  if (status === 401 || reasons.some((r) => /^(API_KEY_\w+|SERVICE_DISABLED|CONSUMER_(INVALID|SUSPENDED))$/.test(r)) || (status === 403 && /\bapi key\b/i.test(message))) return { message, code: "signed_out" };
  if (status === 402 || (status === 429 && /credits?\b.*\bdeplet/i.test(message))) return { message, code: "usage_limit" };
  if (status === 429) {
    const quotas = details.flatMap((d) => (Array.isArray(d?.violations) ? d.violations : [])).map((v: any) => String(v?.quotaId ?? ""));
    if (err.code === "quota_exceeded" || quotas.some((q) => /PerDay/i.test(q))) return { message, code: "usage_limit", resetsAt: nextPacificMidnight(now) };
    const wait = /^([\d.]+)s$/.exec(String(details.find((d) => d?.retryDelay)?.retryDelay ?? ""));
    return { message, ...(wait ? { waitS: Math.ceil(Number(wait[1])) } : {}) };
  }
  return { message };
}

const RATIOS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];

/**
 * An image size in Gemini's terms: "1536x1024" becomes the nearest shape and resolution it offers
 * (3:2 at 1K). A shape ("16:9") or a resolution ("2K") is passed on. 1K is Gemini's own default, so
 * it isn't sent (some models take no resolution).
 */
export function imageConfigOf(size: string | undefined): { aspectRatio?: string; imageSize?: string } | undefined {
  const s = size?.trim() ?? "";
  if (/^\d+:\d+$/.test(s)) return { aspectRatio: s };
  if (/^\dK$/i.test(s)) return { imageSize: s.toUpperCase() };
  const m = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(s);
  const w = Number(m?.[1]);
  const h = Number(m?.[2]);
  if (!w || !h) return undefined;
  const off = (r: string) => {
    const [a, b] = r.split(":").map(Number) as [number, number];
    return Math.abs(Math.log((w / h) * (b / a)));
  };
  const side = Math.sqrt(w * h);
  return { aspectRatio: RATIOS.reduce((best, r) => (off(r) < off(best) ? r : best)), ...(side > 2900 ? { imageSize: "4K" } : side > 1450 ? { imageSize: "2K" } : {}) };
}

/** Prompt tokens include the cached ones, and thinking is counted apart from the answer (billed as output). */
const usageOf = (u: Reply["usageMetadata"]): Usage | undefined =>
  u
    ? {
        inputTokens: Math.max(0, (u.promptTokenCount ?? 0) - (u.cachedContentTokenCount ?? 0)),
        outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
        cacheReadTokens: u.cachedContentTokenCount,
      }
    : undefined;

const bare = (id: string) => id.replace(/^models\//, "");

export default defineProvider({
  kind: "provider",
  type: "gemini",
  title: "Google Gemini",
  description: "Google's Gemini models by API key, for structured answers and images (not agent runs); pay per use.",
  secrets: ["apiKey"],
  secretHelp: {
    apiKey: "A Gemini API key, from aistudio.google.com → API keys.",
  },
  configSchema: (z) =>
    z.object({
      baseUrl: z
        .string()
        .url({ error: "Enter a full web address, starting with https://" })
        .default("https://generativelanguage.googleapis.com/v1beta")
        .describe("The web address Night Shift sends requests to. Leave empty to use Google's own service; change it only to go through a proxy.")
        .meta({ title: "Service address" }),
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
        keyHeader: "x-goog-api-key",
        body,
        signal,
        log: ctx.log,
        // 503: the model is overloaded for a moment.
        retry: [429, 503],
        // A thinking model can take minutes, and answers only when it's done.
        timeoutMs: body === undefined ? 30_000 : 280_000,
        explain: explainError,
      });
    const generate = (model: string, body: unknown, signal?: AbortSignal) => api<Reply>(`/models/${encodeURIComponent(bare(model))}:generateContent`, body, signal);

    /** Why an answer holds nothing to use. */
    const emptyReason = (r: Reply): string => {
      const c = r?.candidates?.[0];
      const why = r?.promptFeedback?.blockReason ?? c?.finishReason;
      if (why === "MAX_TOKENS") return `${ctx.name}'s answer was cut off at the model's length limit`;
      if (why && why !== "STOP") return `${ctx.name} refused: ${c?.finishMessage ?? why}`;
      return `${ctx.name} gave no answer`;
    };

    const listed = async (): Promise<ListedModel[]> => {
      const out: ListedModel[] = [];
      let token: string | undefined;
      do {
        const r = await api<{ models?: ListedModel[]; nextPageToken?: string }>(`/models?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`);
        out.push(...(r?.models ?? []));
        token = r?.nextPageToken || undefined;
      } while (token);
      return out.filter((m) => typeof m?.name === "string" && m.supportedGenerationMethods?.includes("generateContent"));
    };

    return {
      async ask(req) {
        const model = req.model ?? cfg.model;
        if (!model) throw new Error(`${ctx.name} has no model chosen; pick one on the Models page`);
        const r = await generate(
          model,
          {
            ...(req.system ? { systemInstruction: { parts: [{ text: req.system }] } } : {}),
            contents: [{ role: "user", parts: [{ text: req.prompt }] }],
            generationConfig: { responseMimeType: "application/json", responseJsonSchema: geminiSchema(req.jsonSchema) },
          },
          req.signal,
        );
        // Whatever comes of it from here, the call was made: a failure says what it used.
        const failed = (why: string) => billed(new Error(why), { ...usageOf(r?.usageMetadata), costSource: "price" }, bare(r?.modelVersion ?? model));
        const c = r?.candidates?.[0];
        const text = (c?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("");
        if (!text || c?.finishReason === "MAX_TOKENS") throw failed(emptyReason(r));
        let value: unknown;
        try {
          value = JSON.parse(text);
        } catch {
          throw failed(`${ctx.name}'s answer wasn't JSON`);
        }
        return { value, model: bare(r.modelVersion ?? model), usage: { ...usageOf(r.usageMetadata), costSource: "price" } };
      },

      /** One request makes one image, so `n` images are `n` requests. There is no quality setting. */
      async generateImage(req): Promise<ImageResult> {
        const model = req.model ?? cfg.imageModel;
        if (!model) throw new Error(`${ctx.name} has no image model chosen; pick one on the Models page`);
        const imageConfig = imageConfigOf(req.size);
        const mime = req.format === "png" ? "IMAGE_PNG" : req.format === "jpeg" ? "IMAGE_JPEG" : undefined;
        const body = {
          contents: [{ role: "user", parts: [{ text: req.prompt }] }],
          generationConfig: {
            responseModalities: ["TEXT", "IMAGE"],
            ...(imageConfig ? { imageConfig } : {}),
            ...(mime ? { responseFormat: { image: { mimeType: mime } } } : {}),
          },
        };
        const done = await Promise.allSettled(Array.from({ length: Math.max(1, req.n ?? 1) }, () => generate(model, body, req.signal)));
        const replies = done.flatMap((d) => (d.status === "fulfilled" ? [d.value] : []));
        const images = replies.flatMap((r) =>
          (r?.candidates?.[0]?.content?.parts ?? []).flatMap((p) => (!p.thought && p.inlineData?.data ? [{ base64: p.inlineData.data, mime: p.inlineData.mimeType ?? "image/png" }] : [])),
        );
        // Images already made are paid for, so they're returned even when another request failed.
        const failed = done.find((d) => d.status === "rejected");
        const used = replies.map((r) => usageOf(r.usageMetadata));
        const sum = (k: "inputTokens" | "outputTokens" | "cacheReadTokens") => used.reduce((n, u) => n + (u?.[k] ?? 0), 0);
        const usage: Usage = { inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"), cacheReadTokens: sum("cacheReadTokens"), images: images.length, costSource: "price" };
        if (!images.length) {
          const e: Error = failed ? failed.reason : new Error(replies[0]?.candidates?.[0]?.finishReason === "STOP" ? `${ctx.name} returned no image` : emptyReason(replies[0]!));
          throw replies.length ? billed(e, usage, model) : e;
        }
        if (failed) ctx.log(`${images.length} of ${req.n} images made: ${(failed.reason as Error).message}`);
        return { images, model, usage };
      },

      async listModels(): Promise<ModelInfo[]> {
        const [models, prices] = await Promise.all([listed(), readGeminiPrices(ctx.log)]);
        const infos = models.map((m): ModelInfo => {
          const id = bare(m.name);
          return { id, ...(m.displayName ? { title: m.displayName } : {}), ...(m.description ? { description: m.description } : {}), capabilities: capabilitiesOf({ id, inputTokenLimit: m.inputTokenLimit }) };
        });
        return withGeminiPrices(infos, prices ?? GEMINI_PRICES_COPY, prices ? "vendor" : "built-in");
      },

      async status() {
        try {
          return { ok: true, detail: `${(await listed()).length} models available` };
        } catch (e) {
          return { ok: false, detail: (e as Error).message };
        }
      },
    };
  },
});
