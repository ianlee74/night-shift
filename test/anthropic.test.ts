import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { afterEach, describe, expect, it } from "vitest";
import { providerOutage } from "../src/core/step-errors.js";
import anthropic, { apiSchema, capabilitiesOf } from "../src/providers/anthropic.js";
import { CLAUDE_MD_NOTE, setSpawn } from "../src/providers/claude-code.js";
import type { ProviderImpl } from "../src/sdk/index.js";

/** The Anthropic API provider against a fake Messages/Models server, and a fake Claude Code for agent runs. */

const servers: http.Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  setSpawn(null);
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
    expect(req.headers["anthropic-version"]).toBe("2023-06-01");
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

  it("retries busy answers as many times as asked, then gives a usage limit with its reset time", async () => {
    const f = await fake(() => ({ status: 529, headers: { "retry-after": "0" }, body: { type: "error", error: { type: "overloaded_error", message: "Overloaded" } } }));
    const p = await make(f.url, "sk-ant-test", { maxRetries: 2 });
    const e = await p.ask({ prompt: "x", jsonSchema: { type: "object", properties: {} }, model: "m" }).catch((x) => x);
    expect(f.seen).toHaveLength(3);
    expect(e).toMatchObject({ code: "usage_limit", message: expect.stringMatching(/overloaded/) });
    expect(Date.parse(e.resetsAt)).toBeGreaterThan(Date.now());
  });

  it("retries a server error, then reports it as a plain error", async () => {
    let n = 0;
    const f = await fake(() => (++n < 3 ? { status: 500, headers: { "retry-after": "0" }, body: { type: "error", error: { type: "api_error", message: "oops" } } } : { body: message('{"ok":true}') }));
    const p = await make(f.url, "sk-ant-test", { maxRetries: 2 });
    expect((await p.ask({ prompt: "x", jsonSchema: { type: "object", properties: {} }, model: "m" })).value).toEqual({ ok: true });
    n = -10;
    const q = await make(f.url, "sk-ant-test", { maxRetries: 1 });
    const e = await q.ask({ prompt: "x", jsonSchema: { type: "object", properties: {} }, model: "m" }).catch((x) => x);
    expect(e.code).toBeUndefined();
    expect(e.message).toMatch(/answered 500: oops/);
    expect(providerOutage(e)).toBe(true);
    expect(await q.status!()).toMatchObject({ ok: false, unavailable: true });
  });

  it("says so when the service can't be reached", async () => {
    const f = await fake(() => ({ body: {} }));
    const url = f.url;
    for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
    const p = await make(url);
    const e = await p.ask({ prompt: "x", jsonSchema: { type: "object", properties: {} }, model: "m" }).catch((x) => x);
    expect(e.message).toMatch(/couldn't be reached/);
    expect(providerOutage(e)).toBe(true);
    expect(e.message).not.toContain("sk-ant-test");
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
    expect(models[0]).toMatchObject({ title: "Big", released: "2026-10-01", capabilities: ["ask", "agent", "vision", "long-context"] });
    expect(models[1]!.capabilities).toEqual(["agent"]);
    expect(models[1]!.description).toMatch(/Deprecated/);
    expect(capabilitiesOf({ capabilities: null })).toEqual(["ask", "agent"]);
    expect(await p.status!()).toMatchObject({ ok: true });
  });

  it("reads every page of the model list", async () => {
    const f = await fake((r) =>
      r.url.includes("after_id=a-2")
        ? { body: { data: [{ id: "a-3", display_name: "Three", created_at: "2026-01-01T00:00:00Z" }], has_more: false, last_id: "a-3" } }
        : { body: { data: [{ id: "a-1", display_name: "One", created_at: "2026-01-01T00:00:00Z" }, { id: "a-2", display_name: "Two", created_at: "2026-01-01T00:00:00Z" }], has_more: true, last_id: "a-2" } },
    );
    const models = await (await make(f.url)).listModels!();
    expect(models.map((m) => m.id)).toEqual(["a-1", "a-2", "a-3"]);
    expect(f.seen).toHaveLength(2);
    expect(f.seen[0]!.url).toBe("/v1/models?limit=100");
  });
});

describe("agent runs through Claude Code", () => {
  const FAKE = path.join(import.meta.dirname, "fixtures", "fake-claude-cli.mjs");

  /** Runs the provider against a fake Claude Code that plays `msgs` and records how it was started. */
  const run = async (msgs: (resume: boolean) => any[], over: Partial<import("../src/sdk/index.js").ProviderRunRequest> = {}, key: string | undefined = "sk-ant-test", extra: { code?: number; stderr?: string; missing?: boolean } = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-agent-"));
    const rec = path.join(dir, "rec.json");
    const plan = path.join(dir, "plan.json");
    const files: string[] = [];
    setSpawn((file, args, opts) => {
      const resume = args.includes("--resume");
      fs.writeFileSync(plan, JSON.stringify({ lines: msgs(resume), code: extra.code, stderr: extra.stderr }));
      files.push(file);
      return spawn(extra.missing ? path.join(dir, "no-such-program") : process.execPath, extra.missing ? args : [FAKE, ...args], { ...opts, env: { ...opts.env, FAKE_PLAN: plan, FAKE_REC: rec } });
    });
    const events: any[] = [];
    const p = (await anthropic.create({ id: "a", name: "Anthropic", config: anthropic.configSchema!(z).parse({ model: "m-cfg", claudePath: "claude-test" }), secret: async () => key, log: () => {}, z, dataDir: dir } as any)) as ProviderImpl;
    const req = { prompt: "do it", cwd: dir, sessionId: "s-1", resume: false, tools: ["Read", "Edit", "Bash(git:*)"], allowedTools: ["Read", "Edit", "mcp__c__read"], deniedTools: ["Bash"], mcpServers: { c: { command: "node", args: ["b.js"], env: { T: "1" } } }, transcriptPath: path.join(dir, "t", "s-1.jsonl"), dryRun: false, signal: new AbortController().signal, onEvent: (e: any) => events.push(e), ...over };
    const calls = () => (fs.existsSync(rec) ? (JSON.parse(fs.readFileSync(rec, "utf8")) as { argv: string[]; env: Record<string, string>; mcp?: any; mcpFile?: string; prompt?: string }[]) : []);
    try {
      return { r: await p.run!(req), calls: calls(), events, dir, files, err: undefined as any };
    } catch (err) {
      return { r: undefined, calls: calls(), events, dir, files, err: err as any };
    }
  };
  const after = (argv: string[], flag: string) => argv[argv.indexOf(flag) + 1];
  const init = { type: "system", subtype: "init", session_id: "s-1", model: "m-cfg", mcp_servers: [{ name: "c", status: "connected" }] };
  const asst = (id: string, text: string, input = 10) => ({ type: "assistant", message: { id, content: [{ type: "text", text }], usage: { input_tokens: input, output_tokens: 2 } } });
  const ok = { type: "result", subtype: "success", is_error: false, result: "done", session_id: "s-1", total_cost_usd: 0.25, modelUsage: { "m-cfg": { inputTokens: 30, outputTokens: 4, cacheReadInputTokens: 5, cacheCreationInputTokens: 1 } } };

  it("passes only the run's tools, rules, servers and this key, and reports usage", async () => {
    process.env.NS_SHOULD_NOT_LEAK = "x";
    const { r, calls, events, dir, files } = await run(() => [init, asst("m1", "hi"), asst("m1", "hi"), asst("m2", "more", 20), ok]);
    delete process.env.NS_SHOULD_NOT_LEAK;
    expect(files[0]).toBe("claude-test");
    const { argv, env, mcp, mcpFile } = calls[0]!;
    expect(argv[argv.indexOf("--setting-sources") + 1]).toBe("");
    expect(after(argv, "--permission-mode")).toBe("dontAsk");
    expect(after(argv, "--permission-prompts")).toBe("none");
    expect(after(argv, "--tools")).toBe("Read,Edit,Bash");
    expect(after(argv, "--allowedTools")).toBe("Read,Edit,mcp__c__read");
    expect(after(argv, "--disallowedTools")!.split(",")).toEqual(expect.arrayContaining(["Bash", "Read(~/.ssh/**)"]));
    expect(argv).toContain("--strict-mcp-config");
    expect(after(argv, "--model")).toBe("m-cfg");
    expect(after(argv, "--session-id")).toBe("s-1");
    expect(argv).not.toContain("--resume");
    expect(mcp).toEqual({ mcpServers: { c: { type: "stdio", command: "node", args: ["b.js"], env: { T: "1" } } } });
    expect(fs.existsSync(mcpFile!)).toBe(false);
    expect(env.ANTHROPIC_API_KEY).toBe("sk-ant-test");
    expect(env.CLAUDE_CONFIG_DIR).toBe(path.join(dir, "claude"));
    expect(env.NS_SHOULD_NOT_LEAK).toBeUndefined();
    expect(Object.keys(env).some((k) => /^path$/i.test(k))).toBe(true);
    expect(r).toMatchObject({ text: "done", sessionId: "s-1", model: "m-cfg", usage: { inputTokens: 30, outputTokens: 4, cacheReadTokens: 5, cacheWriteTokens: 1, costUsd: 0.25, costSource: "vendor" } });
    // Usage so far counts each API message once.
    expect(events.filter((e) => e.type === "usage").at(-1).usage).toMatchObject({ inputTokens: 30, outputTokens: 4 });
    expect(events.some((e) => e.type === "text" && e.text === "more")).toBe(true);
    expect(fs.readFileSync(path.join(dir, "t", "s-1.jsonl"), "utf8").trim().split("\n")).toHaveLength(6);
  });

  it("gives the run the project's variables and its folder's CLAUDE.md, as a Claude Code account does", async () => {
    const { calls, dir } = await run(() => [init, ok], { system: "Rules.", env: { NODE_ENV: "test", ANTHROPIC_API_KEY: "sk-project", ANTHROPIC_BASE_URL: "http://elsewhere" }, addDirs: ["/lib"] });
    const { argv, env } = calls[0]!;
    expect(env).toMatchObject({ NODE_ENV: "test", ANTHROPIC_API_KEY: "sk-ant-test", ANTHROPIC_BASE_URL: "https://api.anthropic.com", CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1" });
    const i = argv.indexOf("--add-dir");
    expect(argv.slice(i + 1, i + 3)).toEqual([dir, "/lib"]);
    expect(after(argv, "--append-system-prompt")).toBe(`Rules.\n\n${CLAUDE_MD_NOTE}`);
  });

  it("a run that hits its step limit fails, says which setting, and still counts what it used", async () => {
    const { err } = await run(() => [init, asst("m1", "hi"), { ...ok, subtype: "error_max_turns", num_turns: 40, result: undefined }]);
    expect(err.message).toMatch(/limit of 40 steps[\s\S]*Most steps per run/);
    expect(err).toMatchObject({ usage: { costUsd: 0.25, costSource: "vendor", outputTokens: 4 }, model: "m-cfg" });
  });

  it("resumes the same session, and starts fresh when it was never written", async () => {
    const a = await run(() => [init, ok], { resume: true });
    expect(after(a.calls[0]!.argv, "--resume")).toBe("s-1");
    expect(a.calls[0]!.argv).not.toContain("--session-id");
    const b = await run((resume) => (resume ? [{ type: "result", subtype: "error_during_execution", is_error: true, errors: ["No conversation found with session ID: s-1"] }] : [init, ok]), { resume: true });
    expect(b.calls).toHaveLength(2);
    expect(after(b.calls[1]!.argv, "--session-id")).toBe("s-1");
    expect(b.r?.text).toBe("done");
  });

  it("maps a refused key, a rate limit and a stop to the codes routing understands", async () => {
    expect((await run(() => [], {}, "sk-ant-test", { code: 1, stderr: "Invalid API key" })).err).toMatchObject({ code: "signed_out" });
    expect((await run(() => [init, { type: "assistant", error: "authentication_failed", message: { id: "x", model: "<synthetic>", content: [{ type: "text", text: "Invalid API key" }] } }, { ...ok, result: "Invalid API key" }])).err).toMatchObject({ code: "signed_out" });
    expect((await run(() => [init, { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 2_000_000_000 } }, { type: "result", subtype: "error_during_execution", is_error: true, errors: ["rate limited"] }])).err).toMatchObject({ code: "usage_limit", resetsAt: new Date(2_000_000_000_000).toISOString() });
    const ac = new AbortController();
    ac.abort();
    expect((await run(() => [init, ok], { signal: ac.signal })).err).toMatchObject({ code: "aborted" });
    expect((await run(() => [init, ok], {}, "")).err).toMatchObject({ code: "signed_out" });
  });

  it("reads typed errors first, ignores ones it recovered from, and doesn't guess from stray numbers", async () => {
    const err = (code: string, text = "") => ({ type: "assistant", error: code, message: { id: code, model: "<synthetic>", content: [{ type: "text", text }] } });
    expect((await run(() => [init, err("billing_error", "Your credit balance is too low"), ok])).err).toMatchObject({ code: "usage_limit" });
    expect((await run(() => [init, err("overloaded"), ok])).err).toMatchObject({ code: "usage_limit" });
    expect((await run(() => [init, err("server_error", "API Error: 500"), { ...ok, is_error: true, result: "API Error: 500" }])).err).toMatchObject({ code: "unavailable" });
    const other = (await run(() => [init, err("invalid_request", "file 401.txt not found"), ok])).err;
    expect(other).toBeInstanceOf(Error);
    expect(other.code).toBeUndefined();
    // A retried overload followed by a normal reply is a success.
    expect((await run(() => [init, err("overloaded"), asst("m2", "fine"), ok])).r?.text).toBe("done");
    const rl = { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 2_000_000_000 } };
    expect((await run(() => [init, rl, asst("m2", "fine"), ok])).r?.text).toBe("done");
    const mcp = (await run(() => [{ ...init, mcp_servers: [{ name: "c", status: "failed" }] }, asst("m1", "hi"), ok])).err;
    expect(mcp.message).toMatch(/MCP servers didn't connect: c \(failed\)/);
  });

  it("emits limits from a rate_limit_event", async () => {
    const { events } = await run(() => [init, { type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", rateLimitType: "five_hour", utilization: 0.8 } }, ok]);
    expect(events.find((e) => e.type === "limits")?.limits[0]).toMatchObject({ kind: "five_hour", state: "warning" });
  });

  it("a dry run gets read-only tools; models are tagged agent", async () => {
    const { calls } = await run(() => [init, ok], { dryRun: true });
    expect(after(calls[0]!.argv, "--tools")).toBe("Read");
    expect(after(calls[0]!.argv, "--allowedTools")).toBe("Read,mcp__c__read");
    expect(capabilitiesOf({ capabilities: { structured_outputs: { supported: true } } })).toContain("agent");
  });

  it("without Claude Code installed, fails only the run, with install steps and no code", async () => {
    const { err } = await run(() => [], {}, "sk-ant-test", { missing: true });
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBeUndefined();
    expect(err.message).toMatch(/need Claude Code[\s\S]*https:\/\/code\.claude\.com/);
  });
});
