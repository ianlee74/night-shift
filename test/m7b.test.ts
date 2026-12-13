import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import openai, { strictable } from "../src/providers/openai.js";
import typesafe, { plan } from "../src/providers/typesafe.js";
import { defineProvider, type ProviderImpl } from "../src/sdk/index.js";

/** OpenAI and TypeSafe providers against fake HTTP servers, and model routing with fake providers. */

const servers: http.Server[] = [];
let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

type Handler = (req: { method: string; url: string; auth: string; body: any }) => { status?: number; body: unknown; headers?: Record<string, string> };
function fake(h: Handler): Promise<{ url: string; seen: { method: string; url: string; auth: string; body: any }[] }> {
  const seen: { method: string; url: string; auth: string; body: any }[] = [];
  const s = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const r = { method: req.method!, url: req.url!, auth: String(req.headers.authorization ?? ""), body: raw ? JSON.parse(raw) : undefined };
    seen.push(r);
    const out = h(r);
    res.writeHead(out.status ?? 200, { "content-type": "application/json", ...out.headers });
    res.end(JSON.stringify(out.body));
  });
  servers.push(s);
  return new Promise((res) => s.listen(0, "127.0.0.1", () => res({ url: `http://127.0.0.1:${(s.address() as any).port}`, seen })));
}

const ctxOf = (config: unknown, key = "sk-test") => ({ id: "p", name: "P", config, secret: async () => key || undefined, log: () => {}, z });

describe("OpenAI provider", () => {
  it("asks through the Responses API with a strict schema and reads usage", async () => {
    const f = await fake((r) =>
      r.url === "/v1/responses"
        ? { body: { model: "m-1-2026", status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: '{"ok":true}' }] }], usage: { input_tokens: 12, output_tokens: 3, input_tokens_details: { cached_tokens: 2 } } } }
        : { status: 404, body: {} },
    );
    const p = (await openai.create(ctxOf(openai.configSchema!(z).parse({ baseUrl: `${f.url}/v1` })))) as ProviderImpl;
    const schema = z.toJSONSchema(z.object({ ok: z.boolean() }));
    const r = await p.ask({ prompt: "hi", system: "be brief", jsonSchema: schema, model: "m-1" });
    expect(r.value).toEqual({ ok: true });
    expect(r.model).toBe("m-1-2026");
    expect(r.usage).toMatchObject({ inputTokens: 12, outputTokens: 3, cacheReadTokens: 2 });
    const body = f.seen[0]!.body;
    expect(f.seen[0]!.auth).toBe("Bearer sk-test");
    expect(body.model).toBe("m-1");
    expect(body.input[0]).toEqual({ role: "system", content: "be brief" });
    expect(body.text.format).toMatchObject({ type: "json_schema", strict: true });
    expect(body.text.format.schema.$schema).toBeUndefined();
  });

  it("uses non-strict output for schemas with optional fields", () => {
    expect(strictable(z.toJSONSchema(z.object({ a: z.string() })))).toBe(true);
    expect(strictable(z.toJSONSchema(z.object({ a: z.string().optional() })))).toBe(false);
  });

  it("reports refusals, quota and bad keys", async () => {
    let mode = "refuse";
    const f = await fake(() =>
      mode === "refuse"
        ? { body: { output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }] } }
        : mode === "quota"
          ? { status: 429, body: { error: { code: "insufficient_quota", message: "You exceeded your quota" } } }
          : { status: 401, body: { error: { code: "invalid_api_key", message: "bad key" } } },
    );
    const p = (await openai.create(ctxOf(openai.configSchema!(z).parse({ baseUrl: f.url, model: "m" })))) as ProviderImpl;
    const ask = () => p.ask({ prompt: "x", jsonSchema: z.toJSONSchema(z.object({ a: z.string() })) });
    await expect(ask()).rejects.toThrow(/refused/);
    mode = "quota";
    await expect(ask()).rejects.toMatchObject({ code: "usage_limit" });
    mode = "key";
    await expect(ask()).rejects.toMatchObject({ code: "signed_out" });
  });

  it("needs a model and a key", async () => {
    const p = (await openai.create(ctxOf(openai.configSchema!(z).parse({ baseUrl: "http://127.0.0.1:9" })))) as ProviderImpl;
    await expect(p.ask({ prompt: "x", jsonSchema: {} })).rejects.toThrow(/no model chosen/);
    const q = (await openai.create(ctxOf(openai.configSchema!(z).parse({ baseUrl: "http://127.0.0.1:9", model: "m" }), ""))) as ProviderImpl;
    await expect(q.ask({ prompt: "x", jsonSchema: {} })).rejects.toMatchObject({ code: "signed_out" });
  });

  it("generates images and lists models", async () => {
    const f = await fake((r) =>
      r.url === "/images/generations"
        ? { body: { created: 1, data: [{ b64_json: "aGVsbG8=" }], usage: { input_tokens: 5, output_tokens: 100 } } }
        : { body: { object: "list", data: [{ id: "chat-x", object: "model", created: 1700000000, owned_by: "o" }, { id: "img-image-x", object: "model", created: 1, owned_by: "o" }, { id: "text-embedding-x", object: "model", created: 1, owned_by: "o" }] } },
    );
    const p = (await openai.create(ctxOf(openai.configSchema!(z).parse({ baseUrl: f.url, imageModel: "img-image-x" })))) as ProviderImpl;
    const img = await p.generateImage!({ prompt: "an otter", size: "1024x1024" });
    expect(img.images).toEqual([{ base64: "aGVsbG8=", mime: "image/png" }]);
    expect(img.usage).toMatchObject({ images: 1, inputTokens: 5 });
    expect(f.seen[0]!.body).toMatchObject({ model: "img-image-x", prompt: "an otter", n: 1, size: "1024x1024", output_format: "png" });
    const models = await p.listModels!();
    expect(models.map((m) => [m.id, m.capabilities])).toEqual([
      ["chat-x", ["ask"]],
      ["img-image-x", ["image-generation"]],
      ["text-embedding-x", []],
    ]);
  });
});

describe("TypeSafe provider", () => {
  it("maps booleans, enums and small integer ranges to Jev questions", () => {
    const s = z.toJSONSchema(z.object({ urgent: z.boolean().describe("Is it urgent?"), team: z.enum(["billing", "tech"]), level: z.number().int().min(1).max(3) }));
    const p = plan(s)!;
    expect(p.questions).toEqual({
      urgent: { type: "noul", instructions: "Is it urgent?" },
      team: { type: "choice", instructions: "team", criteria: { billing: null, tech: null } },
      level: { type: "score", instructions: "level", criteria: ["1", "2", "3"] },
    });
    expect(plan(z.toJSONSchema(z.object({ text: z.string() })))).toBeNull();
    expect(plan(z.toJSONSchema(z.object({ n: z.number().int().min(0).max(100) })))).toBeNull();
  });

  it("asks /v1/systemone and reads answers, confidence and usage", async () => {
    const f = await fake((r) =>
      r.url === "/v1/systemone"
        ? {
            body: {
              model: "jev-9.0.0",
              answers: {
                urgent: { type: "noul", noul: 0.9 },
                team: { type: "choice", choice: "tech", confidence: 0.8, probabilities: { billing: 0.2, tech: 0.8 } },
                level: { type: "score", score: 1.6, confidence: 0.5, legend: {}, probabilities: {} },
              },
              usage: { input_tokens: 40, output_tokens: 6 },
            },
          }
        : { body: { models: [{ name: "jev-latest", description: "newest", release_date: "2026-10-14" }] } },
    );
    const p = (await typesafe.create(ctxOf(typesafe.configSchema!(z).parse({ baseUrl: f.url })))) as ProviderImpl;
    const s = z.toJSONSchema(z.object({ urgent: z.boolean(), team: z.enum(["billing", "tech"]), level: z.number().int().min(1).max(3) }));
    expect(p.canAsk!(s)).toBe(true);
    expect(p.canAsk!(z.toJSONSchema(z.object({ text: z.string() })))).toBe(false);
    const r = await p.ask({ prompt: "Site is down for everyone", system: "Ticket:", jsonSchema: s, model: "jev-latest" });
    expect(r.value).toEqual({ urgent: true, team: "tech", level: 3 });
    expect(r.confidence).toMatchObject({ urgent: 0.9, team: 0.8, level: 0.5 });
    expect(r.model).toBe("jev-9.0.0");
    expect(r.usage).toMatchObject({ inputTokens: 40, outputTokens: 6 });
    expect(f.seen[0]!.body).toMatchObject({ model: "jev-latest", state: "Ticket:\n\nSite is down for everyone" });
    // The listed alias points at a version from TypeSafe's models page (here its built-in copy: no web in tests).
    const jev = { input: 0.042, output: 0 };
    expect(await p.listModels!()).toEqual([
      { id: "jev-latest", description: "newest", released: "2026-10-14", capabilities: ["decide"], aliasOf: "jev-1.14.0", family: "jev", price: jev, priceFrom: "built-in" },
      { id: "jev-1.14.0", title: "Jev 1.14", capabilities: ["decide"], family: "jev", price: jev, priceFrom: "built-in" },
      { id: "jev-1.13.0", title: "Jev 1.13", capabilities: ["decide"], family: "jev", price: jev, priceFrom: "built-in" },
    ]);
  });

  it("reads the credit left without ever failing the status check", async () => {
    expect((typesafe.configSchema!(z).parse({}) as { topOffUsd: number }).topOffUsd).toBe(25);
    const models = { models: [{ name: "jev-latest" }] };
    const make = async (credit: () => { status?: number; body: unknown }) => {
      const f = await fake((r) => (r.url === "/v1/models" ? { body: models } : credit()));
      return (await typesafe.create(ctxOf(typesafe.configSchema!(z).parse({ baseUrl: f.url })))) as ProviderImpl;
    };
    const ok = await make(() => ({ body: { credits_remaining_usd: 12.4 } }));
    expect((await ok.status!()).limits).toEqual([{ kind: "credit", remainingUsd: 12.4, state: "ok" }]);
    const nested = await make(() => ({ body: { data: { credits_remaining_usd: 0 } } }));
    expect((await nested.status!()).limits).toEqual([{ kind: "credit", remainingUsd: 0, state: "limited" }]);
    for (const c of [{ status: 404, body: {} }, { status: 500, body: {} }, { body: { other: 1 } }]) {
      const st = await (await make(() => c)).status!();      expect(st.ok).toBe(true);
      expect(st.limits).toBeUndefined();
    }
  });

  it("reports validation details", async () => {
    const f = await fake(() => ({ status: 422, body: { detail: [{ loc: ["body", "model"], msg: "unknown model", type: "value_error" }] } }));
    const p = (await typesafe.create(ctxOf(typesafe.configSchema!(z).parse({ baseUrl: f.url, model: "nope" })))) as ProviderImpl;
    await expect(p.ask({ prompt: "x", jsonSchema: z.toJSONSchema(z.object({ a: z.boolean() })) })).rejects.toThrow(/body.model unknown model/);
  });

  it("retries when overloaded (529) and explains size and context errors", async () => {
    let n = 0;
    const f = await fake(() => (++n === 1 ? { status: 529, body: {}, headers: { "retry-after": "0" } } : { status: 200, body: { model: "jev-1", answers: { a: { type: "noul", noul: 0.9 } }, usage: { input_tokens: 3 } } }));
    const p = (await typesafe.create(ctxOf(typesafe.configSchema!(z).parse({ baseUrl: f.url, model: "jev-latest" })))) as ProviderImpl;
    expect((await p.ask({ prompt: "x", jsonSchema: z.toJSONSchema(z.object({ a: z.boolean() })) })).value).toEqual({ a: true });
    expect(n).toBe(2);
    const big = await fake(() => ({ status: 413, body: {} }));
    const pb = (await typesafe.create(ctxOf(typesafe.configSchema!(z).parse({ baseUrl: big.url, model: "jev-latest" })))) as ProviderImpl;
    await expect(pb.ask({ prompt: "x", jsonSchema: z.toJSONSchema(z.object({ a: z.boolean() })) })).rejects.toThrow(/32 MiB/);
    const long = await fake(() => ({ status: 400, body: { detail: "max_tokens_exceeded" } }));
    const pl = (await typesafe.create(ctxOf(typesafe.configSchema!(z).parse({ baseUrl: long.url, model: "jev-latest" })))) as ProviderImpl;
    await expect(pl.ask({ prompt: "x", jsonSchema: z.toJSONSchema(z.object({ a: z.boolean() })) })).rejects.toThrow(/context length/);
  });
});

// ───────────── routing ─────────────

const calls: { provider: string; kind: string; model?: string }[] = [];
const fakeProvider = (type: string, o: { canAsk?: (s: any) => boolean; image?: boolean; run?: boolean; models?: string[]; fail?: "usage_limit" } = {}) =>
  defineProvider({
    kind: "provider",
    type,
    title: type,
    create: (ctx) => ({
      canAsk: o.canAsk,
      async ask(req) {
        calls.push({ provider: ctx.id, kind: "ask", model: req.model });
        if (o.fail) throw Object.assign(new Error("limit"), { code: o.fail });
        const props = Object.keys((req.jsonSchema as any).properties ?? {});
        const value = props.includes("choice") ? { choice: (req.jsonSchema as any).properties.choice.enum.at(-1) } : { ok: true };
        return { value, confidence: { choice: 0.7 }, model: req.model, usage: { inputTokens: 1_000_000, outputTokens: 500_000 } };
      },
      ...(o.run ? { run: async (req: any) => (calls.push({ provider: ctx.id, kind: "run", model: req.model }), { text: "done", model: req.model }) } : {}),
      ...(o.image ? { generateImage: async (req: any) => (calls.push({ provider: ctx.id, kind: "image", model: req.model }), { images: [{ base64: "eA==", mime: "image/png" }], model: req.model }) } : {}),
      ...(o.models ? { listModels: async () => o.models!.map((id) => ({ id, capabilities: ["ask" as const] })) } : {}),
    }),
  });

function setup() {
  calls.length = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-m7b-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const reg = new Registry();
  reg.register(fakeProvider("chatty", { run: true, models: ["big", "small"] }));
  reg.register(fakeProvider("classifier", { canAsk: (s) => !!s.properties?.choice, models: ["jev-a"] }));
  reg.register(fakeProvider("painter", { image: true }));
  reg.register(fakeProvider("tired", { fail: "usage_limit" }));
  const clock = { now: 1_000_000 };
  const e = new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => clock.now });
  const s = e.store;
  s.putConfig("provider", { id: "chat", name: "Chat", type: "chatty", config: {}, isDefault: true });
  s.putConfig("provider", { id: "cls", name: "Classifier", type: "classifier", config: {}, isDefault: false });
  s.putConfig("provider", { id: "paint", name: "Painter", type: "painter", config: {}, isDefault: false });
  s.putConfig("provider", { id: "tired", name: "Tired", type: "tired", config: {}, isDefault: false });
  const lastCall = () => s.db.prepare("SELECT provider, model, task, reason, cost_usd, cost_source, ok FROM ai_calls ORDER BY id DESC LIMIT 1").get() as any;
  return { e, s, clock, lastCall };
}

describe("model routing", () => {
  it("uses the default provider when nothing is chosen", async () => {
    const { e, lastCall } = setup();
    await e.ai.ask(undefined, { prompt: "x", schema: (zz) => zz.object({ ok: zz.boolean() }) }, { task: "understand" });
    expect(calls).toEqual([{ provider: "chat", kind: "ask", model: undefined }]);
    expect(lastCall()).toMatchObject({ provider: "chat", task: "understand", reason: "Chat (first choice)", cost_source: "unknown" });
  });

  it("decides with the decide list, skipping a classifier for free-text questions", async () => {
    const { e, lastCall } = setup();
    e.ai.setRouting("decide", [{ provider: "cls", model: "jev-a" }]);
    e.ai.setRouting("default", [{ provider: "cls", model: "jev-a" }, { provider: "chat", model: "small" }]);
    const d = await e.ai.decide({}, { question: "Which?", choices: { a: "first", b: "second" } }, {});
    expect(d).toEqual({ choice: "b", confidence: 0.7 });
    expect(calls.at(-1)).toEqual({ provider: "cls", kind: "ask", model: "jev-a" });
    // Free text: the classifier can't answer, so the next choice is used and the reason says why.
    await e.ai.ask(undefined, { prompt: "x", schema: (zz) => zz.object({ text: zz.string().optional(), ok: zz.boolean() }) }, { task: "summarize" });
    expect(calls.at(-1)).toEqual({ provider: "chat", kind: "ask", model: "small" });
    expect(lastCall().reason).toBe("Chat / small, because Classifier can't answer this kind of question");
  });

  it("falls back past a paused provider and pauses it after a limit", async () => {
    const { e, lastCall } = setup();
    e.ai.setRouting("quick", [{ provider: "tired" }, { provider: "chat", model: "big" }]);
    const ask = () => e.ai.ask(undefined, { prompt: "x", schema: (zz) => zz.object({ ok: zz.boolean() }) }, { task: "quick" });
    await expect(ask()).rejects.toMatchObject({ code: "usage_limit" });
    expect(e.ai.pausedUntil("tired")).toBeTruthy();
    await ask();
    expect(calls.at(-1)).toEqual({ provider: "chat", kind: "ask", model: "big" });
    expect(lastCall().reason).toBe("Chat / big, failing over because Tired is paused");
  });

  it("owner overrides win; module preferences come before the app list", async () => {
    const { e } = setup();
    e.ai.setRouting("build", [{ provider: "chat", model: "big" }]);
    const schema = (zz: typeof z) => zz.object({ ok: zz.boolean() });
    await e.ai.ask({ pref: { model: "small" } }, { prompt: "x", schema }, { task: "build" });
    expect(calls.at(-1)?.model).toBe("small");
    await e.ai.ask({ pref: { model: "small" }, overrides: [{ build: [{ provider: "chat", model: "big" }] }] }, { prompt: "x", schema }, { task: "build" });
    expect(calls.at(-1)?.model).toBe("big");
    // The worker's provider setting is an override for every task; the module's model still applies.
    await e.ai.ask({ provider: "chat", pref: "small" }, { prompt: "x", schema }, { task: "build" });
    expect(calls.at(-1)).toEqual({ provider: "chat", kind: "ask", model: "small" });
  });

  it("routes images to a provider that makes them and prices calls", async () => {
    const { e, lastCall } = setup();
    await expect(e.ai.image({}, { prompt: "otter" }, {})).rejects.toThrow(/can't make images/);
    e.ai.setRouting("image", [{ provider: "chat" }, { provider: "paint", model: "p1" }]);
    e.ai.setPrice("paint", "p1", { image: 0.04 });
    const r = await e.ai.image({}, { prompt: "otter" }, {});
    expect(r.images).toHaveLength(1);
    expect(lastCall()).toMatchObject({ provider: "paint", model: "p1", cost_usd: 0.04, cost_source: "price" });
    e.ai.setPrice("chat", "big", { input: 3, output: 10 });
    await e.ai.ask({ provider: "chat", pref: "big" }, { prompt: "x", schema: (zz) => zz.object({ ok: zz.boolean() }) }, {});
    expect(lastCall().cost_usd).toBeCloseTo(3 + 5);
  });

  it("follows newest-in-family, skips and flags models the vendor dropped", async () => {
    const { e, lastCall } = setup();
    await e.ai.models("chat");
    e.ai.setRouting("understand", [{ provider: "chat", model: "gone" }, { provider: "chat", model: "newest:sm" }]);
    expect(e.ai.missingModels()).toEqual([{ task: "understand", provider: "chat", model: "gone" }]);
    await e.ai.ask(undefined, { prompt: "x", schema: (zz) => zz.object({ ok: zz.boolean() }) }, { task: "understand" });
    expect(calls.at(-1)?.model).toBe("small");
    expect(lastCall().reason).toBe("Chat / small, because Chat: gone is no longer listed");
  });

  it("owner tags replace reported capabilities", async () => {
    const { e } = setup();
    e.ai.setTags("chat", "big", ["agent", "long-context"]);
    const m = await e.ai.models("chat");
    expect(m.find((x) => x.id === "big")?.capabilities).toEqual(["agent", "long-context"]);
    expect(m.find((x) => x.id === "small")?.capabilities).toEqual(["ask"]);
  });
});
