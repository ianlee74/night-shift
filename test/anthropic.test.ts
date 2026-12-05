import http from "node:http";
import { z } from "zod";
import { afterEach, describe, expect, it } from "vitest";
import anthropic, { apiSchema, capabilitiesOf } from "../src/providers/anthropic.js";
import type { ProviderImpl } from "../src/sdk/index.js";

/** The Anthropic API provider against a fake Messages/Models server. */

const servers: http.Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders; body: any };
type Handler = (req: Seen) => { status?: number; body: unknown; headers?: Record<string, string> };
function fake(h: Handler): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const s = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const r = { method: req.method!, url: req.url!, headers: req.headers, body: raw ? JSON.parse(raw) : undefined };
    seen.push(r);
    const out = h(r);
    res.writeHead(out.status ?? 200, { "content-type": "application/json", ...out.headers });
    res.end(JSON.stringify(out.body));
  });
  servers.push(s);
  return new Promise((res) => s.listen(0, "127.0.0.1", () => res({ url: `http://127.0.0.1:${(s.address() as any).port}`, seen })));
}

const make = async (baseUrl: string, key: string | undefined = "sk-ant-test", extra: object = {}) =>
  (await anthropic.create({ id: "a", name: "Anthropic", config: anthropic.configSchema!(z).parse({ baseUrl, maxRetries: 0, ...extra }), secret: async () => key, log: () => {}, z } as any)) as ProviderImpl;

const message = (text: string, over: object = {}) => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "m-2026",
  content: [{ type: "text", text }],
  stop_reason: "end_turn",
  usage: { input_tokens: 20, output_tokens: 4, cache_read_input_tokens: 5, cache_creation_input_tokens: 1 },
  ...over,
});

describe("Anthropic API provider", () => {
  it("asks through the Messages API with a JSON schema and reads usage", async () => {
    const f = await fake((r) => (r.url === "/v1/messages" ? { body: message('{"ok":true,"n":3}') } : { status: 404, body: {} }));
    const p = await make(f.url, "sk-ant-test", { effort: "low" });
    const schema = z.toJSONSchema(z.object({ ok: z.boolean(), n: z.number().int().min(1).max(5), s: z.string().max(10).optional() }));
    const r = await p.ask({ prompt: "hi", system: "be brief", jsonSchema: schema, model: "m" });
    expect(r.value).toEqual({ ok: true, n: 3 });
    expect(r.model).toBe("m-2026");
    expect(r.usage).toMatchObject({ inputTokens: 20, outputTokens: 4, cacheReadTokens: 5, cacheWriteTokens: 1, costSource: "price" });
    const req = f.seen[0]!;
    expect(String(req.headers["x-api-key"] ?? req.headers.authorization)).toContain("sk-ant-test");
    expect(req.body.model).toBe("m");
    expect(req.body.system).toBe("be brief");
    expect(req.body.messages).toEqual([{ role: "user", content: "hi" }]);
    expect(req.body.output_config.effort).toBe("low");
    const sent = req.body.output_config.format;
    expect(sent.type).toBe("json_schema");
    expect(sent.schema.$schema).toBeUndefined();
    expect(sent.schema.additionalProperties).toBe(false);
    expect(sent.schema.properties.n.minimum).toBeUndefined();
    expect(sent.schema.properties.s.maxLength).toBeUndefined();
    expect(req.body.thinking).toBeUndefined();
  });

  it("closes objects and refuses open maps", () => {
    expect(apiSchema({ type: "object", properties: { a: { type: "object", properties: {} } } }).properties.a.additionalProperties).toBe(false);
    expect(apiSchema(z.toJSONSchema(z.object({ m: z.record(z.string(), z.number()) })))).toBeUndefined();
    expect(apiSchema({ type: "array", items: { type: "string" }, minItems: 1, maxItems: 3 })).toEqual({ type: "array", items: { type: "string" }, minItems: 1 });
  });

  it("reports refusals, cut-off answers and non-JSON", async () => {
    let mode = "refusal";
    const f = await fake(() => ({
      body:
        mode === "refusal"
          ? message("", { content: [], stop_reason: "refusal", stop_details: { type: "refusal", explanation: "not allowed" } })
          : mode === "cut"
            ? message('{"ok":', { stop_reason: "max_tokens" })
            : message("plain words"),
    }));
    const p = await make(f.url);
    const ask = () => p.ask({ prompt: "x", jsonSchema: z.toJSONSchema(z.object({ ok: z.boolean() })), model: "m" });
    await expect(ask()).rejects.toThrow(/refused: not allowed/);
    mode = "cut";
    await expect(ask()).rejects.toThrow(/cut off/);
    mode = "text";
    await expect(ask()).rejects.toThrow(/wasn't JSON/);
  });

  it("maps bad keys, billing, spend limits and overloads to routing codes", async () => {
    let mode = "auth";
    const f = await fake(() => {
      if (mode === "auth") return { status: 401, body: { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } } };
      if (mode === "billing") return { status: 402, body: { type: "error", error: { type: "billing_error", message: "credit balance too low" } } };
      if (mode === "spend") return { status: 429, body: { type: "error", error: { type: "rate_limit_error", message: "spend limit", details: { error_code: "enforced_spend_limit_reached" } } } };
      if (mode === "rate") return { status: 429, headers: { "retry-after": "30" }, body: { type: "error", error: { type: "rate_limit_error", message: "slow down" } } };
      return { status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "bad schema" } } };
    });
    const p = await make(f.url);
    const ask = () => p.ask({ prompt: "x", jsonSchema: z.toJSONSchema(z.object({ ok: z.boolean() })), model: "m" }).catch((e) => e);
    expect(await ask()).toMatchObject({ code: "signed_out" });
    mode = "billing";
    expect(await ask()).toMatchObject({ code: "usage_limit" });
    mode = "spend";
    expect(await ask()).toMatchObject({ code: "usage_limit", message: expect.stringMatching(/spend limit/) });
    mode = "rate";
    const rl = await ask();
    expect(rl.code).toBe("usage_limit");
    expect(Date.parse(rl.resetsAt) - Date.now()).toBeGreaterThan(20_000);
    mode = "bad";
    const bad = await ask();
    expect(bad.code).toBeUndefined();
    expect(bad.message).toMatch(/400: bad schema/);
    for (const e of [await ask()]) expect(JSON.stringify({ m: e.message })).not.toContain("sk-ant-test");
  });

  it("needs its key before calling and never reads ANTHROPIC_API_KEY", async () => {
    const f = await fake(() => ({ body: message('{"ok":true}') }));
    const old = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "sk-ant-env";
    try {
      const p = await make(f.url, "");
      await expect(p.ask({ prompt: "x", jsonSchema: { type: "object", properties: {} }, model: "m" })).rejects.toMatchObject({ code: "signed_out" });
      expect(f.seen).toHaveLength(0);
      expect(await p.status!()).toMatchObject({ ok: false });
    } finally {
      if (old === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = old;
    }
  });

  it("lists models with capabilities from the Models API, skipping retired ones", async () => {
    const f = await fake((r) =>
      r.url.startsWith("/v1/models")
        ? {
            body: {
              data: [
                { type: "model", id: "big-1", display_name: "Big", created_at: "2026-10-01T00:00:00Z", lifecycle: "active", max_input_tokens: 1_000_000, max_tokens: 64000, capabilities: { structured_outputs: { supported: true }, image_input: { supported: true } } },
                { type: "model", id: "old-1", display_name: "Old", created_at: "2024-01-01T00:00:00Z", lifecycle: "retired", max_input_tokens: 200000, capabilities: null },
                { type: "model", id: "plain-1", display_name: "Plain", created_at: "2025-01-01T00:00:00Z", lifecycle: "deprecated", max_input_tokens: 200000, capabilities: { structured_outputs: { supported: false }, image_input: { supported: false } } },
              ],
              has_more: false,
              first_id: "big-1",
              last_id: "plain-1",
            },
          }
        : { status: 404, body: {} },
    );
    const p = await make(f.url);
    const models = await p.listModels!();
    expect(models.map((m) => m.id)).toEqual(["big-1", "plain-1"]);
    expect(models[0]).toMatchObject({ title: "Big", released: "2026-10-01", capabilities: ["ask", "vision", "long-context"] });
    expect(models[1]!.capabilities).toEqual([]);
    expect(models[1]!.description).toMatch(/Deprecated/);
    expect(capabilitiesOf({ capabilities: null })).toEqual(["ask"]);
    expect(await p.status!()).toMatchObject({ ok: true });
  });
});
