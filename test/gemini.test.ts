import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { z } from "zod";
import { afterEach, describe, expect, it } from "vitest";
import gemini, { capabilitiesOf, explainError, geminiSchema, imageConfigOf, nextPacificMidnight } from "../src/providers/gemini.js";
import { GEMINI_PRICES_COPY, GEMINI_PRICES_URL, parseGeminiPrices, setPriceFetch } from "../src/providers/price-pages.js";
import type { ProviderImpl } from "../src/sdk/index.js";

/** The Google Gemini provider against a fake HTTP server, and Google's price page. */

const page = fs.readFileSync(path.join(import.meta.dirname, "fixtures", "prices", "gemini.md.txt"), "utf8");
const servers: http.Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  setPriceFetch(async (url) => {
    throw new Error(`no network in tests (${url})`);
  });
});

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: any;
}
async function fake(h: (r: Seen) => { status?: number; body: unknown }) {
  const seen: Seen[] = [];
  const s = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const r = { method: req.method!, url: req.url!, headers: req.headers, body: raw ? JSON.parse(raw) : undefined };
    seen.push(r);
    const out = h(r);
    res.writeHead(out.status ?? 200, { "content-type": "application/json" });
    res.end(JSON.stringify(out.body));
  });
  servers.push(s);
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  return { url: `http://127.0.0.1:${(s.address() as { port: number }).port}`, seen };
}
const make = async (config: Record<string, unknown>, key = "g-test", logs: string[] = []) =>
  (await gemini.create({ id: "g", name: "Gemini", config: gemini.configSchema!(z).parse(config), secret: async () => key, log: (m: string) => logs.push(m) } as any)) as ProviderImpl;
const answer = (text: string, more: object = {}) => ({ candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }], ...more });
const OK = z.toJSONSchema(z.object({ ok: z.boolean() }));

/** Google's real answer to a made-up key (December 2026). */
const BAD_KEY = {
  error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID", domain: "googleapis.com" }] },
};
const quota = (quotaId: string, retryDelay: string) => ({
  error: { code: 429, message: "You exceeded your current quota", status: "RESOURCE_EXHAUSTED", details: [{ violations: [{ quotaId }] }, { retryDelay }] },
});

describe("Google Gemini provider", () => {
  it("asks with a JSON schema and reads the answer and usage", async () => {
    const f = await fake(() => ({
      body: {
        ...answer('{"ok":true}', { modelVersion: "g-1-001", usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 30, candidatesTokenCount: 5, thoughtsTokenCount: 40 } }),
        candidates: [{ content: { parts: [{ text: "Let me think", thought: true }, { text: '{"ok":' }, { text: "true}" }] }, finishReason: "STOP" }],
      },
    }));
    const r = await (await make({ baseUrl: `${f.url}/v1beta/` })).ask({ prompt: "hi", system: "be brief", jsonSchema: OK, model: "models/g-1" });
    expect(r).toMatchObject({ value: { ok: true }, model: "g-1-001", usage: { inputTokens: 70, cacheReadTokens: 30, outputTokens: 45, costSource: "price" } });
    const s = f.seen[0]!;
    expect(s.url).toBe("/v1beta/models/g-1:generateContent");
    expect(s.headers["x-goog-api-key"]).toBe("g-test");
    expect(s.headers.authorization).toBeUndefined();
    expect(s.body).toEqual({
      systemInstruction: { parts: [{ text: "be brief" }] },
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
      generationConfig: { responseMimeType: "application/json", responseJsonSchema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false } },
    });
  });

  it("sends only the schema keywords Gemini knows, leaving property names alone", () => {
    const s = z.object({ pattern: z.string().min(2).regex(/a/), kind: z.literal("x"), n: z.number().int(), level: z.number().int().min(1).max(3), map: z.record(z.string(), z.number()), on: z.iso.date(), or: z.string().nullable() });
    expect(geminiSchema(z.toJSONSchema(s))).toEqual({
      type: "object",
      properties: {
        pattern: { type: "string" },
        kind: { type: "string", enum: ["x"] },
        n: { type: "integer" },
        level: { type: "integer", minimum: 1, maximum: 3 },
        map: { type: "object", additionalProperties: { type: "number" } },
        on: { type: "string", format: "date" },
        or: { type: ["string", "null"] },
      },
      required: ["pattern", "kind", "n", "level", "map", "on", "or"],
      additionalProperties: false,
    });
  });

  it("says why there's no answer", async () => {
    let body: unknown = { promptFeedback: { blockReason: "PROHIBITED_CONTENT" } };
    const f = await fake(() => ({ body }));
    const p = await make({ baseUrl: f.url, model: "m" });
    const ask = () => p.ask({ prompt: "x", jsonSchema: OK });
    await expect(ask()).rejects.toThrow("refused: PROHIBITED_CONTENT");
    body = { candidates: [{ finishReason: "SAFETY" }] };
    await expect(ask()).rejects.toThrow("refused: SAFETY");
    body = { candidates: [{ content: { parts: [{ text: '{"ok":' }] }, finishReason: "MAX_TOKENS" }] };
    await expect(ask()).rejects.toThrow("cut off");
    body = answer("sure!");
    await expect(ask()).rejects.toThrow("wasn't JSON");
  });

  it("reports a bad key as signed out, and a used-up daily quota or credit as a usage limit", async () => {
    let out: { status: number; body: unknown } = { status: 400, body: BAD_KEY };
    const f = await fake(() => out);
    const p = await make({ baseUrl: f.url, model: "m" });
    const ask = () => p.ask({ prompt: "x", jsonSchema: OK });
    await expect(ask()).rejects.toMatchObject({ code: "signed_out" });
    expect(await p.status!()).toMatchObject({ ok: false, detail: expect.stringContaining("API key not valid") });
    out = { status: 429, body: quota("GenerateRequestsPerDayPerProjectPerModel-FreeTier", "20s") };
    const e = await ask().catch((x) => x);
    expect(e.code).toBe("usage_limit");
    expect(Date.parse(e.resetsAt)).toBeGreaterThan(Date.now());
    out = { status: 402, body: { error: { code: "payment_required", message: "Your Prepay credit balance is depleted." } } };
    await expect(ask()).rejects.toMatchObject({ code: "usage_limit" });
    out = { status: 400, body: { error: { code: 400, status: "INVALID_ARGUMENT", message: "schema too deep" } } };
    const plain = await ask().catch((x) => x);
    expect(plain.code).toBeUndefined();
    expect(plain.message).toContain("schema too deep");
  });

  it("waits as long as a per-minute limit says, then tries again", async () => {
    let n = 0;
    const f = await fake(() => (++n === 1 ? { status: 429, body: quota("GenerateRequestsPerMinutePerProjectPerModel", "0s") } : { body: answer('{"ok":true}') }));
    const logs: string[] = [];
    expect((await (await make({ baseUrl: f.url, model: "m" }, "k", logs)).ask({ prompt: "x", jsonSchema: OK })).value).toEqual({ ok: true });
    expect(n).toBe(2);
    expect(logs).toEqual(["rate limited; waiting 0s"]);
    expect(explainError(429, quota("PerMinute", "12.3s"))).toMatchObject({ waitS: 13 });
  });

  it("knows when daily quotas reset, in winter and summer", () => {
    expect(nextPacificMidnight(Date.parse("2026-12-24T12:00:00Z"))).toBe("2026-12-25T08:00:00.000Z");
    expect(nextPacificMidnight(Date.parse("2026-07-01T12:00:00Z"))).toBe("2026-07-02T07:00:00.000Z");
  });

  it("needs a model and a key", async () => {
    await expect((await make({ baseUrl: "http://127.0.0.1:9" })).ask({ prompt: "x", jsonSchema: {} })).rejects.toThrow(/no model chosen/);
    await expect((await make({ baseUrl: "http://127.0.0.1:9", model: "m" }, "")).ask({ prompt: "x", jsonSchema: {} })).rejects.toMatchObject({ code: "signed_out" });
  });

  it("makes images, one request each, in the nearest shape", async () => {
    let n = 0;
    const f = await fake(() =>
      ++n === 3
        ? { status: 400, body: { error: { code: 400, message: "no" } } }
        : { body: { candidates: [{ content: { parts: [{ text: "Here" }, { inlineData: { mimeType: "image/jpeg", data: "aGVsbG8=" } }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1120 } } },
    );
    const p = await make({ baseUrl: f.url, imageModel: "banana" });
    const r = await p.generateImage!({ prompt: "an otter", size: "1536x1024", format: "png", n: 2 });
    expect(r).toMatchObject({ images: [{ base64: "aGVsbG8=", mime: "image/jpeg" }, { mime: "image/jpeg" }], model: "banana", usage: { images: 2, inputTokens: 10, outputTokens: 2240 } });
    expect(f.seen[0]!.body.generationConfig).toEqual({ responseModalities: ["TEXT", "IMAGE"], imageConfig: { aspectRatio: "3:2" }, responseFormat: { image: { mimeType: "IMAGE_PNG" } } });
    await expect(p.generateImage!({ prompt: "x" })).rejects.toThrow(/answered 400: no/);
  });

  it("maps image sizes", () => {
    expect(imageConfigOf(undefined)).toBeUndefined();
    expect(imageConfigOf("auto")).toBeUndefined();
    expect(imageConfigOf("1024x1024")).toEqual({ aspectRatio: "1:1" });
    expect(imageConfigOf("2048x2048")).toEqual({ aspectRatio: "1:1", imageSize: "2K" });
    expect(imageConfigOf("3840x2160")).toEqual({ aspectRatio: "16:9", imageSize: "2K" });
    expect(imageConfigOf("4096x4096")).toEqual({ aspectRatio: "1:1", imageSize: "4K" });
    expect(imageConfigOf("16:9")).toEqual({ aspectRatio: "16:9" });
    expect(imageConfigOf("4k")).toEqual({ imageSize: "4K" });
  });

  it("lists every page of models that generate content, with prices from Google's page or the copy", async () => {
    const m = (id: string, o: object = {}) => ({ name: `models/${id}`, displayName: id.toUpperCase(), supportedGenerationMethods: ["generateContent"], ...o });
    const f = await fake((r) =>
      r.url.includes("pageToken=p2")
        ? { body: { models: [m("gemini-nano-banana-3"), m("gemini-3.8-flash-tts")] } }
        : { body: { models: [m("gemini-3.8-flash", { inputTokenLimit: 1_048_576 }), m("gemini-embedding-001", { supportedGenerationMethods: ["embedContent"] })], nextPageToken: "p2" } },
    );
    const p = await make({ baseUrl: f.url });
    expect(await p.listModels!()).toEqual([
      { id: "gemini-3.8-flash", title: "GEMINI-3.8-FLASH", capabilities: ["ask", "vision", "long-context"], price: GEMINI_PRICES_COPY["gemini-3.8-flash"], priceFrom: "built-in" },
      { id: "gemini-nano-banana-3", title: "GEMINI-NANO-BANANA-3", capabilities: ["image-generation"], price: { input: 1.5, output: 30 }, priceFrom: "built-in" },
      { id: "gemini-3.8-flash-tts", title: "GEMINI-3.8-FLASH-TTS", capabilities: [] },
    ]);
    setPriceFetch(async (url) => (url === GEMINI_PRICES_URL ? page : ""));
    expect((await p.listModels!()).map((x) => x.priceFrom)).toEqual(["vendor", "vendor", undefined]);
    expect(await p.status!()).toEqual({ ok: true, detail: "3 models available" });
    expect(capabilitiesOf({ id: "gemma-4-31b-it" })).toEqual(["ask"]);
  });
});

describe("Google's price page", () => {
  const dec = parseGeminiPrices(page, Date.parse("2026-12-24T12:00:00Z"));

  it("reads the Standard paid rates, long prompts and image output", () => {
    expect(dec["gemini-4-carbon"]).toEqual({ input: 4, output: 20, cacheRead: 0.2 });
    expect(dec["gemini-3.1-flash-lite"]).toEqual({ input: 0.25, output: 1.5, cacheRead: 0.025 });
    const pro = { input: 2, output: 12, cacheRead: 0.2, longContext: { above: 200_000, input: 4, output: 18, cacheRead: 0.4 } };
    expect(dec["gemini-3.1-pro-preview"]).toEqual(pro);
    expect(dec["gemini-3.1-pro-preview-customtools"]).toEqual(pro);
    expect(dec["gemini-nano-banana-3"]).toEqual({ input: 1.5, output: 30 });
    expect(dec["gemini-2.5-flash-image"]).toEqual({ input: 0.3, image: 0.039 });
  });

  it("follows a price that changes on a date, by Google's calendar", () => {
    expect(dec["gemini-3.8-flash"]).toEqual({ input: 0.75, output: 3.75, cacheRead: 0.075 });
    // Still December 31 in Pacific time.
    expect(parseGeminiPrices(page, Date.parse("2027-01-01T07:00:00Z"))["gemini-3.8-flash"]!.input).toBe(0.75);
    expect(parseGeminiPrices(page, Date.parse("2027-01-01T09:00:00Z"))["gemini-3.8-flash"]).toEqual({ input: 1.5, output: 7.5, cacheRead: 0.15 });
  });

  it("leaves out what it can't read", () => {
    expect(dec["gemini-4-live-translate"]).toBeUndefined();
    expect(parseGeminiPrices(page.replace("$4.00", "ask us"))["gemini-4-carbon"]).toBeUndefined();
    expect(parseGeminiPrices("# Pricing\n\nCall sales.")).toEqual({});
  });
});
