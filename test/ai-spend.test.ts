import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import anthropic from "../src/providers/anthropic.js";
import { explainError } from "../src/providers/gemini.js";
import { pause } from "../src/providers/http.js";
import openai from "../src/providers/openai.js";
import { defineProvider, type ModelInfo, type ProviderImpl } from "../src/sdk/index.js";

/** What AI calls cost: failed ones too, budgets with several calls at once, and reading model lists once. */

let clean: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of clean.reverse()) await c();
  clean = [];
});

function setup(impl: Partial<ProviderImpl>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-spend-"));
  const db = new DatabaseSync(path.join(dir, "t.db"));
  clean.push(() => fs.rmSync(dir, { recursive: true, force: true }), () => db.close());
  const clock = { now: new Date(2026, 11, 2, 10).getTime() };
  const r = new Registry();
  r.register(defineProvider({ kind: "provider", type: "x", title: "X", create: () => ({ ask: async () => ({ value: {} }), ...impl }) }));
  const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), clock: () => clock.now });
  for (const id of ["a", "b"]) e.store.putConfig("provider", { id, name: id.toUpperCase(), type: "x", config: {}, isDefault: id === "a" });
  e.store.setSetting("models.routing", { default: [{ provider: "a", model: "m" }] });
  // A dollar a token out, nothing in.
  for (const id of ["a", "b"]) e.ai.setPrice(id, "m", { input: 0, output: 1_000_000 });
  const calls = () => db.prepare("SELECT * FROM ai_calls ORDER BY id").all() as any[];
  const ask = (meta = {}) => e.ai.ask(undefined, { prompt: "q", schema: z.object({}) }, meta);
  return { e, clock, calls, ask, dir };
}

async function serve(reply: (n: number) => { status?: number; body: unknown } | null) {
  let n = 0;
  const s = http.createServer((q, r) => {
    q.resume();
    q.on("end", () => {
      const a = reply(++n);
      if (!a) return;
      r.writeHead(a.status ?? 200, { "content-type": "application/json" });
      r.end(JSON.stringify(a.body));
    });
  });
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  clean.push(() => (s.closeAllConnections(), new Promise((ok) => s.close(ok))));
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, seen: () => n };
}
const make = (mod: typeof openai, baseUrl: string) =>
  mod.create({ id: "p", name: "P", config: mod.configSchema!(z).parse({ baseUrl, model: "m" }), secret: async () => "key", log: () => {}, z } as never) as ProviderImpl;
const q = { prompt: "x", jsonSchema: { type: "object", properties: {} } };

describe("failed calls that were billed", () => {
  it("are recorded with what they used, for questions, images and runs", async () => {
    const fail = async (): Promise<never> => {
      throw Object.assign(new Error("cut off"), { usage: { outputTokens: 3 }, model: "m" });
    };
    const { e, calls, ask, dir } = setup({ ask: fail, generateImage: fail, run: fail });
    await expect(ask()).rejects.toThrow("cut off");
    await expect(e.ai.image({}, { prompt: "x" }, {})).rejects.toThrow("cut off");
    await expect(e.ai.run(undefined, { prompt: "x", cwd: dir, sessionId: "s", resume: false, tools: [], allowedTools: [], mcpServers: {}, transcriptPath: path.join(dir, "t.jsonl"), dryRun: false, signal: new AbortController().signal, onEvent: () => {} }, {})).rejects.toThrow("cut off");
    expect(calls().map((c) => [c.kind, c.ok, c.cost_usd, c.model])).toEqual([["ask", 0, 3, "m"], ["image", 0, 3, "m"], ["run", 0, 3, "m"]]);
    expect(e.store.spend({ from: 0 }).usd).toBe(9);
  });

  it("carry their usage out of a provider", async () => {
    const s = await serve(() => ({ body: { model: "m-1", content: [{ type: "text", text: "{" }], stop_reason: "max_tokens", usage: { input_tokens: 5, output_tokens: 16 } } }));
    await expect(make(anthropic as never, s.url).ask(q)).rejects.toMatchObject({ message: expect.stringMatching(/cut off/), usage: { inputTokens: 5, outputTokens: 16 }, model: "m-1" });
  });
});

describe("vendor answers", () => {
  it("OpenAI's cached tokens are counted once", async () => {
    const s = await serve(() => ({ body: { model: "m", output_text: "{}", usage: { input_tokens: 100, output_tokens: 2, input_tokens_details: { cached_tokens: 80 } } } }));
    expect((await make(openai, s.url).ask(q)).usage).toMatchObject({ inputTokens: 20, cacheReadTokens: 80, outputTokens: 2 });
  });

  it("a 403 fails only that call; a 401 means signed out", async () => {
    const s = await serve((n) => ({ status: n === 1 ? 403 : 401, body: { error: { message: "no access to this model" } } }));
    const p = make(openai, s.url);
    const denied = await p.ask(q).catch((e) => e);
    expect(denied.message).toMatch(/403: no access/);
    expect(denied.code).toBeUndefined();
    expect(await p.ask(q).catch((e) => e)).toMatchObject({ code: "signed_out" });
    expect(explainError(403, { error: { message: "You do not have permission to use this model" } })?.code).toBeUndefined();
    expect(explainError(403, { error: { message: "x", details: [{ reason: "API_KEY_SERVICE_BLOCKED" }] } })?.code).toBe("signed_out");
  });

  it("a wait before another try ends when the call is stopped", async () => {
    const ac = new AbortController();
    const p = pause(60_000, ac.signal);
    ac.abort(new Error("stopped"));
    await expect(p).rejects.toThrow("stopped");
    const s = await serve(() => ({ status: 529, body: {} }));
    const c = new AbortController();
    const asked = make(anthropic as never, s.url).ask({ ...q, signal: c.signal });
    setTimeout(() => c.abort(), 100);
    const at = Date.now();
    await expect(asked).rejects.toThrow();
    expect(Date.now() - at).toBeLessThan(400);
  });

  it("a question that timed out isn't asked, and billed, again", async () => {
    const s = await serve(() => null);
    const real = AbortSignal.timeout;
    AbortSignal.timeout = () => real.call(AbortSignal, 150);
    try {
      await expect(make(anthropic as never, s.url).ask(q)).rejects.toThrow(/no answer within/);
    } finally {
      AbortSignal.timeout = real;
    }
    expect(s.seen()).toBe(1);
  });
});

describe("budgets with several calls at once", () => {
  const slow = () => {
    const gates: (() => void)[] = [];
    return { gates, ask: () => new Promise<any>((ok) => gates.push(() => ok({ value: {}, model: "m", usage: { outputTokens: 5 } }))) };
  };
  const settle = () => new Promise((r) => setTimeout(r, 20));

  it("hold questions that the ones being answered are likely to leave no room for", async () => {
    const g = slow();
    const { e, ask } = setup({ ask: g.ask });
    e.ai.budgets.set([{ id: "app", scope: "app", period: "day", limitUsd: 3000 }]);
    const all = [ask(), ask(), ask(), ask()].map((p) => p.then(() => "ok", (x) => x));
    await settle();
    // Each is taken to use 2,000 tokens, a dollar each: two fill $3,000.
    expect(g.gates).toHaveLength(2);
    for (const open of g.gates.splice(0)) open();
    const r = await Promise.all(all);
    expect(r.slice(0, 2)).toEqual(["ok", "ok"]);
    expect(r[2]).toMatchObject({ code: "budget", message: expect.stringMatching(/going now/) });
    // They used far less, so the next is asked.
    const next = ask();
    await settle();
    g.gates[0]!();
    await next;
  });

  it("send a question on to the job's next account when the first one's budget is taken", async () => {
    const g = slow();
    const { e, ask, calls } = setup({ ask: g.ask });
    e.store.setSetting("models.routing", { default: [{ provider: "a", model: "m" }, { provider: "b", model: "m" }] });
    e.ai.budgets.set([{ id: "pa", scope: "provider", target: "a", period: "day", limitUsd: 1000 }]);
    const all = [ask(), ask()];
    await settle();
    for (const open of g.gates) open();
    await Promise.all(all);
    expect(calls().map((c) => c.provider).sort()).toEqual(["a", "b"]);
  });

  it("don't hold a lone question, or a subscription's", async () => {
    const g = slow();
    const { e, ask } = setup({ ask: g.ask, costSource: "api-equivalent" });
    e.ai.budgets.set([{ id: "app", scope: "app", period: "day", limitUsd: 1 }]);
    const all = [ask(), ask()];
    await settle();
    expect(g.gates).toHaveLength(2);
    for (const open of g.gates) open();
    await Promise.all(all).catch(() => {});
  });

  it("give the store the project a pipeline's call was made in", async () => {
    const { e, ask } = setup({});
    const record = vi.spyOn(e.store, "recordAi");
    e.store.putConfig("project", { id: "one", name: "One" } as never);
    e.store.putConfig("pipeline", { id: "p", name: "P", project: "one", running: false, triggers: [], steps: [], edges: [] } as never);
    await ask({ pipeline: "p" });
    expect(record.mock.calls[0]![0]).toMatchObject({ pipeline: "p", project: "one" });
  });

  it("count a pipeline's calls under the project it was in", async () => {
    const { e, ask } = setup({ ask: async () => ({ value: {}, model: "m", usage: { outputTokens: 2 } }) });
    for (const id of ["one", "two"]) e.store.putConfig("project", { id, name: id } as never);
    const put = (project: string) => e.store.putConfig("pipeline", { id: "p", name: "P", project, running: false, triggers: [], steps: [], edges: [] } as never);
    const spent = (target: string) => e.ai.budgets.state({ id: target, scope: "project", target, period: "day", limitUsd: 10, warnAt: 0.8, includeEquivalent: false, enabled: true }).spent;
    put("one");
    await ask({ pipeline: "p" });
    put("two");
    expect([spent("one"), spent("two")]).toEqual([2, 0]);
  });
});

describe("model lists", () => {
  it("are read once however many ask, and a failure is remembered for a minute", async () => {
    let n = 0;
    let fail = true;
    const { e, clock } = setup({
      listModels: async (): Promise<ModelInfo[]> => {
        n++;
        await new Promise((r) => setTimeout(r, 10));
        if (fail) throw new Error("no program");
        return [{ id: "m", capabilities: ["ask"] }];
      },
    });
    const many = () => Promise.allSettled([e.ai.models("a"), e.ai.models("a"), e.ai.models("a")]);
    expect((await many()).map((r) => r.status)).toEqual(["rejected", "rejected", "rejected"]);
    await many();
    expect(n).toBe(1);
    // Refresh asks again at once; so does everyone after a minute.
    await expect(e.ai.models("a", true)).rejects.toThrow("no program");
    expect(n).toBe(2);
    fail = false;
    clock.now += 61_000;
    expect((await e.ai.models("a")).map((m) => m.id)).toEqual(["m"]);
    expect(n).toBe(3);
  });

  it("read before an account changed aren't kept", async () => {
    let open!: () => void;
    const { e } = setup({ listModels: () => new Promise<ModelInfo[]>((ok) => (open = () => ok([{ id: "old", capabilities: ["ask"] }]))) });
    const first = e.ai.models("a");
    await new Promise((r) => setTimeout(r, 5));
    e.ai.reset("a");
    open();
    await first;
    expect(e.ai.listedAt("a")).toBeNull();
  });
});
