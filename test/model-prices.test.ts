import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { withClaudePrices } from "../src/providers/anthropic.js";
import claudeCode, { claudeCodeModels, LIST_TIMEOUT, setSpawn, type ClaudeCodeModel } from "../src/providers/claude-code.js";
import {
  ANTHROPIC_PRICES_COPY,
  ANTHROPIC_PRICES_URL,
  parseAnthropicPrices,
  parseTypeSafeModels,
  readAnthropicPrices,
  readTypeSafeModels,
  setPriceFetch,
  TYPESAFE_MODELS_URL,
} from "../src/providers/price-pages.js";
import { withTypeSafeVersions } from "../src/providers/typesafe.js";
import { defineProvider, type ModelInfo, type ProviderImpl } from "../src/sdk/index.js";

/** What Claude Code's `supportedModels()` gave on a subscription sign-in (December 2026). */
const CLAUDE_CODE_LIST: ClaudeCodeModel[] = [
  { value: "default", resolvedModel: "claude-opus-5-5", displayName: "Default (recommended)" },
  { value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus 5.5" },
  { value: "fable", resolvedModel: "claude-fable-5-2", displayName: "Fable 5.2" },
  { value: "sonnet", resolvedModel: "claude-sonnet-5-5", displayName: "Sonnet 5.5" },
  { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku 5.5" },
  { value: "claude-fable-5-1", resolvedModel: "claude-fable-5-1", displayName: "Fable 5.1" },
  { value: "claude-haiku-4-5-20251001", resolvedModel: "claude-haiku-4-5-20251001", displayName: "Haiku 4.5" },
  { value: "claude-opus-5", resolvedModel: "claude-opus-5", displayName: "Opus 5" },
  { value: "claude-fable-5", resolvedModel: "claude-fable-5", displayName: "Fable 5" },
  { value: "claude-opus-4-8", resolvedModel: "claude-opus-4-8", displayName: "Opus 4.8" },
];

/** Model prices from the vendors' price pages, versions under aliases, and pricing calls by the version that ran. */

const page = (name: string) => fs.readFileSync(path.join(import.meta.dirname, "fixtures", "prices", name), "utf8");
const pages: Record<string, string> = { [ANTHROPIC_PRICES_URL]: page("anthropic.md"), [TYPESAFE_MODELS_URL]: page("typesafe.md") };

const dirs: string[] = [];
const dbs: DatabaseSync[] = [];
afterEach(() => {
  // Back to the tests' default: no web.
  setPriceFetch(async (url) => {
    throw new Error(`no network in tests (${url})`);
  });
  for (const d of dbs.splice(0)) if (d.isOpen) d.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("Anthropic's price page", () => {
  it("reads each current model's rates, with a long-prompt tier and no retired models", () => {
    const rows = parseAnthropicPrices(page("anthropic.md"));
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by["claude-opus-5-5"]).toMatchObject({ name: "Claude Opus 5.5", family: "opus", version: [5, 5], price: { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 } });
    expect(by["claude-sonnet-5"]!.price).toEqual({ input: 2, cacheWrite: 2.5, cacheRead: 0.2, output: 10 });
    expect(by["claude-mythos-5-2"]).toBeDefined();
    expect(by["claude-haiku-5-5"]!.price).toEqual({ input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5, longContext: { above: 100_000, input: 0.5, cacheWrite: 0.625, cacheRead: 0.05, output: 2.5 } });
    expect(by["claude-opus-4-1"]).toBeUndefined();
    expect(by["claude-sonnet-4"]).toBeUndefined();
  });

  it("leaves out a row it can't read, and gives nothing for a page it doesn't know", async () => {
    const md = page("anthropic.md").replace("| Claude Opus 5 | $5 / MTok |", "| Claude Opus 5 | ask us |");
    expect(parseAnthropicPrices(md).map((r) => r.id)).not.toContain("claude-opus-5");
    expect(parseAnthropicPrices("# Pricing\n\nCall sales.")).toEqual([]);
    const logs: string[] = [];
    setPriceFetch(async () => "# Pricing\n\nCall sales.");
    expect(await readAnthropicPrices((m) => logs.push(m))).toBeNull();
    setPriceFetch(async () => {
      throw new Error("offline");
    });
    expect(await readAnthropicPrices((m) => logs.push(m))).toBeNull();
    expect(logs.join("\n")).toMatch(/no price table[\s\S]*offline/);
  });

  it("lists the models Claude Code itself offers, aliases first, priced from the price page", () => {
    const ms = claudeCodeModels(CLAUDE_CODE_LIST, parseAnthropicPrices(page("anthropic.md")), "vendor");
    expect(ms.filter((m) => m.aliasOf).map((m) => [m.id, m.aliasOf, m.title])).toEqual([
      ["opus", "claude-opus-5-5", "Claude Opus (newest)"],
      ["fable", "claude-fable-5-2", "Claude Fable (newest)"],
      ["sonnet", "claude-sonnet-5-5", "Claude Sonnet (newest)"],
      ["haiku", "claude-haiku-5-5", "Claude Haiku (newest)"],
    ]);
    expect(ms.some((m) => m.id === "default")).toBe(false);
    expect(ms[1]).toMatchObject({ family: "fable", priceFrom: "vendor", price: { input: 8, output: 40 } });
    expect(ms.filter((m) => m.family === "fable" && !m.aliasOf).map((m) => m.id)).toEqual(["claude-fable-5-2", "claude-fable-5-1", "claude-fable-5"]);
    expect(ms.filter((m) => m.family === "opus" && !m.aliasOf).map((m) => m.id)).toEqual(["claude-opus-5-5", "claude-opus-5", "claude-opus-4-8"]);
    expect(ms.find((m) => m.id === "claude-haiku-4-5-20251001")).toMatchObject({ family: "haiku", title: "Claude Haiku 4.5", price: { input: 1, output: 5 } });
  });

  describe("Claude Code's model list over its control protocol", () => {
    const FAKE = path.join(import.meta.dirname, "fixtures", "fake-claude-cli.mjs");
    const list = async (plan: object) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-list-"));
      dirs.push(dir);
      const rec = path.join(dir, "rec.json");
      const planFile = path.join(dir, "plan.json");
      fs.writeFileSync(planFile, JSON.stringify(plan));
      setSpawn((_file, args, opts) => spawn(process.execPath, [FAKE, ...args], { ...opts, env: { ...opts.env, FAKE_PLAN: planFile, FAKE_REC: rec } }));
      try {
        const p = (await claudeCode.create({ id: "cc", name: "CC", config: claudeCode.configSchema!(z).parse({}), secret: async () => undefined, log: () => {}, z } as any)) as ProviderImpl;
        return { p, calls: () => JSON.parse(fs.readFileSync(rec, "utf8")) as { argv: string[]; stdin: string[] }[] };
      } catch (e) {
        setSpawn(null);
        throw e;
      }
    };
    afterEach(() => setSpawn(null));

    it("asks the configured program to initialize and reads the models, sending no prompt", async () => {
      const { p, calls } = await list({ models: CLAUDE_CODE_LIST });
      const ms = await p.listModels!();
      expect(ms.find((m) => m.id === "fable")).toMatchObject({ aliasOf: "claude-fable-5-2" });
      const [c] = calls();
      expect(c!.argv).toContain("--input-format");
      expect(c!.argv[c!.argv.indexOf("--input-format") + 1]).toBe("stream-json");
      expect(c!.argv[c!.argv.indexOf("--setting-sources") + 1]).toBe("");
      expect(c!.argv).not.toContain("-p");
      expect(c!.stdin).toHaveLength(1);
      expect(JSON.parse(c!.stdin[0]!)).toMatchObject({ type: "control_request", request: { subtype: "initialize" } });
    });

    it("turns an error response into an error", async () => {
      const { p } = await list({ error: "Not logged in. Please run /login" });
      await expect(p.listModels!()).rejects.toMatchObject({ code: "signed_out" });
    });

    it("gives up when Claude Code never answers", async () => {
      LIST_TIMEOUT.ms = 300;
      try {
        const { p } = await list({ hang: true });
        await expect(p.listModels!()).rejects.toThrow(/didn't list its models within/);
      } finally {
        LIST_TIMEOUT.ms = 60_000;
      }
    });
  });

  it("prices the API's models by display name, else by id without its date", () => {
    const listed: ModelInfo[] = [
      { id: "claude-opus-5-5", title: "Claude Opus 5.5", capabilities: ["ask"] },
      { id: "claude-haiku-4-5-20251001", title: "Haiku (old name)", capabilities: ["ask"] },
      { id: "claude-new-1", title: "Claude New 1", capabilities: ["ask"] },
    ];
    const out = withClaudePrices(listed, ANTHROPIC_PRICES_COPY, "built-in");
    expect(out[0]).toMatchObject({ family: "opus", price: { input: 4 }, priceFrom: "built-in" });
    expect(out[1]).toMatchObject({ family: "haiku", price: { input: 1, output: 5 } });
    expect(out[2]!.price).toBeUndefined();
  });
});

describe("TypeSafe's models page", () => {
  it("reads versions, their per-million price, free output and the aliases", async () => {
    expect(parseTypeSafeModels(page("typesafe.md"))).toEqual({
      versions: [
        { id: "jev-1.14.0", title: "Jev 1.14", price: { input: 0.042, output: 0 } },
        { id: "jev-1.13.0", title: "Jev 1.13", price: { input: 0.042, output: 0 } },
      ],
      aliases: { "jev-latest": "jev-1.14.0", "jev-preview": "jev-1.14.0" },
    });
    // Only a per-Btok price: converted.
    const btok = page("typesafe.md").replace("Price (per Btok / per Mtok)", "Price (per Btok)").replace(/\\\$42 \/ \\\$0\.042/g, "\\$84");
    expect(parseTypeSafeModels(btok).versions[0]!.price).toEqual({ input: 0.084, output: 0 });
    setPriceFetch(async (url) => pages[url]!);
    expect((await readTypeSafeModels())?.versions).toHaveLength(2);
  });

  it("points each listed alias at its version and lists the versions", () => {
    const parsed = parseTypeSafeModels(page("typesafe.md"));
    const out = withTypeSafeVersions(
      [
        { id: "jev-latest", capabilities: ["decide"] },
        { id: "jev-preview", capabilities: ["decide"] },
      ],
      parsed,
      "vendor",
    );
    expect(out.map((m) => [m.id, m.aliasOf ?? null, m.family])).toEqual([
      ["jev-latest", "jev-1.14.0", "jev"],
      ["jev-preview", "jev-1.14.0", "jev"],
      ["jev-1.14.0", null, "jev"],
      ["jev-1.13.0", null, "jev"],
    ]);
    expect(out.every((m) => m.priceFrom === "vendor" && m.price?.input === 0.042)).toBe(true);
  });
});

describe("pricing calls", () => {
  /** A provider whose model list and answers the test sets. */
  const state: { models: ModelInfo[]; answer: string; tokens: number } = { models: [], answer: "", tokens: 0 };
  const priced = defineProvider({
    kind: "provider",
    type: "priced",
    title: "Priced",
    create: () => ({
      async ask() {
        return { value: { ok: true }, model: state.answer, usage: { inputTokens: state.tokens, outputTokens: 1_000_000 } };
      },
      listModels: async () => state.models,
    }),
  });
  function setup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-prices-"));
    dirs.push(dir);
    const db = new DatabaseSync(path.join(dir, "t.db"));
    dbs.push(db);
    const reg = new Registry();
    reg.register(priced);
    const clock = { now: Date.UTC(2026, 11, 8) };
    const e = new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => clock.now });
    e.store.putConfig("provider", { id: "p", name: "P", type: "priced", config: {}, isDefault: true });
    const ask = async () => {
      await e.ai.ask(undefined, { prompt: "x", schema: (z) => z.object({ ok: z.boolean() }) }, { task: "understand" });
      return e.store.db.prepare("SELECT model, cost_usd, cost_source FROM ai_calls ORDER BY id DESC LIMIT 1").get() as { model: string; cost_usd: number | null; cost_source: string };
    };
    return { e, clock, ask };
  }
  const vendor = (models: ModelInfo[]) => models.map((m) => (m.price ? { ...m, priceFrom: "vendor" as const } : m));

  it("prices a call by the version that answered, through its alias either way", async () => {
    const { e, ask } = setup();
    state.models = vendor([
      { id: "jev-latest", aliasOf: "jev-1.14.0", family: "jev", capabilities: ["ask"], price: { input: 0.042, output: 0 } },
      { id: "jev-1.14.0", family: "jev", capabilities: ["ask"] },
    ]);
    state.tokens = 1_000_000;
    await e.ai.models("p", true);
    // The version has no price of its own: its alias's applies.
    state.answer = "jev-1.14.0";
    expect(await ask()).toEqual({ model: "jev-1.14.0", cost_usd: 0.042, cost_source: "price" });
    // A price you set on the version wins; one on the alias also reaches the version.
    e.ai.setPrice("p", "jev-latest", { input: 1, output: 0 });
    expect((await ask()).cost_usd).toBeCloseTo(1);
    e.ai.setPrice("p", "jev-1.14.0", { input: 2, output: 0 });
    expect((await ask()).cost_usd).toBeCloseTo(2);
    // A dated id matches its undated one.
    state.answer = "jev-1.14.0-20261014";
    expect((await ask()).cost_usd).toBeCloseTo(2);
    state.answer = "unknown-model";
    expect((await ask()).cost_source).toBe("unknown");
  });

  it("uses long-prompt rates for a question over the threshold, never for summed run usage", async () => {
    const { e, ask } = setup();
    state.models = vendor([{ id: "h", capabilities: ["ask"], price: { input: 0.1, output: 0.5, longContext: { above: 100_000, input: 0.5, output: 2.5 } } }]);
    await e.ai.models("p", true);
    state.answer = "h";
    state.tokens = 50_000;
    expect((await ask()).cost_usd).toBeCloseTo(0.05 * 0.1 + 0.5);
    state.tokens = 200_000;
    expect((await ask()).cost_usd).toBeCloseTo(0.2 * 0.5 + 2.5);
    const runUsage = (e.ai as any).costed("p", "h", { inputTokens: 200_000, outputTokens: 1_000_000 });
    expect(runUsage.costUsd).toBeCloseTo(0.2 * 0.1 + 0.5);
  });

  it("marks where each price came from and keeps an earlier read when the page can't be read", async () => {
    const { e, clock } = setup();
    state.models = vendor([{ id: "m", capabilities: ["ask"], price: { input: 3, output: 15 } }]);
    const first = await e.ai.models("p", true);
    expect(first[0]).toMatchObject({ priceFrom: "vendor", priceAt: clock.now, price: { input: 3 } });
    const readAt = clock.now;
    clock.now += 86_400_000;
    // The page couldn't be read this time: the module's own copy is older than the earlier read.
    state.models = [{ id: "m", capabilities: ["ask"], price: { input: 2, output: 10 }, priceFrom: "built-in" }];
    const second = await e.ai.models("p", true);
    expect(second[0]).toMatchObject({ priceFrom: "earlier", priceAt: readAt, price: { input: 3 } });
    // Your own price is marked as yours, and clearing it brings the vendor's back.
    e.ai.setPrice("p", "m", { input: 9 });
    expect((await e.ai.models("p"))[0]).toMatchObject({ priceFrom: "owner", price: { input: 9 } });
    e.ai.setPrice("p", "m", null);
    expect((await e.ai.models("p"))[0]).toMatchObject({ priceFrom: "earlier", price: { input: 3 } });
  });
  it("lets a price you set on an alias win over its version's listed price", async () => {
    const { e, ask } = setup();
    state.models = vendor([
      { id: "jev-latest", aliasOf: "jev-1.14.0", family: "jev", capabilities: ["ask"], price: { input: 0.042, output: 0 } },
      { id: "jev-1.14.0", family: "jev", capabilities: ["ask"], price: { input: 0.042, output: 0 } },
    ]);
    state.tokens = 1_000_000;
    await e.ai.models("p", true);
    state.answer = "jev-1.14.0";
    expect((await ask()).cost_usd).toBeCloseTo(0.042);
    e.ai.setPrice("p", "jev-latest", { input: 1, output: 0 });
    expect((await ask()).cost_usd).toBeCloseTo(1);
  });

  it("keeps versions and where aliases pointed when a refresh falls back to the module's copy", async () => {
    const { e } = setup();
    state.models = vendor([
      { id: "jev-latest", aliasOf: "jev-2.0.0", family: "jev", capabilities: ["ask"], price: { input: 0.05 } },
      { id: "jev-2.0.0", family: "jev", capabilities: ["ask"], price: { input: 0.05 } },
      { id: "jev-1.14.0", family: "jev", capabilities: ["ask"], price: { input: 0.042 } },
    ]);
    await e.ai.models("p", true);
    e.ai.setRouting("understand", [{ provider: "p", model: "jev-2.0.0" }]);
    // The page can't be read; the module's copy predates jev-2.0.0.
    state.models = [
      { id: "jev-latest", aliasOf: "jev-1.14.0", family: "jev", capabilities: ["ask"], price: { input: 0.042 }, priceFrom: "built-in" },
      { id: "jev-1.14.0", family: "jev", capabilities: ["ask"], price: { input: 0.042 }, priceFrom: "built-in" },
    ];
    const ms = await e.ai.models("p", true);
    expect(ms.find((m) => m.id === "jev-latest")).toMatchObject({ aliasOf: "jev-2.0.0", priceFrom: "earlier", price: { input: 0.05 } });
    expect(ms.find((m) => m.id === "jev-2.0.0")).toMatchObject({ priceFrom: "earlier" });
    expect(e.ai.missingModels()).toEqual([]);
  });

  it("follows newest: among a family's versions", async () => {
    const { e, ask } = setup();
    state.models = claudeCodeModels(CLAUDE_CODE_LIST, parseAnthropicPrices(page("anthropic.md")), "vendor");
    await e.ai.models("p", true);
    e.ai.setRouting("understand", [{ provider: "p", model: "newest:claude-opus" }]);
    state.answer = "claude-opus-5-5";
    state.tokens = 0;
    await ask();
    const r = e.store.db.prepare("SELECT reason FROM ai_calls ORDER BY id DESC LIMIT 1").get() as { reason: string };
    expect(r.reason).toBe("P / claude-opus-5-5 (first choice)");
  });
});

describe("the models table", () => {
  it("shows aliases, then a family's versions folded under them, and says what Refresh found", async () => {
    const { modelRows, refreshNote } = await import("../src/renderer/pages/settings/models-view.js");
    const ms = withTypeSafeVersions([{ id: "jev-latest", capabilities: ["decide"] }, { id: "jev-preview", capabilities: ["decide"] }, { id: "other", capabilities: ["decide"] }], parseTypeSafeModels(page("typesafe.md")), "vendor");
    const rows = modelRows(ms).map((r) => (r.kind === "model" ? `${r.m.id}${r.version ? ` <${r.version}>` : ""}${r.pointedBy?.length ? ` [${r.pointedBy.join(",")}]` : ""}` : `+${r.count} ${r.family}`));
    expect(rows).toEqual(["jev-latest", "jev-preview", "+2 jev", "jev-1.14.0 <jev> [jev-latest,jev-preview]", "jev-1.13.0 <jev>", "other"]);
    const now = 1_000;
    expect(refreshNote({ models: ms, listedAt: now }, now)).toMatch(/^Prices read from the vendor's price page just now\.$/);
    expect(refreshNote({ models: [{ id: "a", priceFrom: "built-in" }, { id: "b", priceFrom: "owner" }], listedAt: now }, now)).toMatch(/Night Shift's own copy.* 1 price is yours/);
    expect(refreshNote({ models: [{ id: "a" }], listedAt: now }, now)).toMatch(/set them with Edit/);
    // Listing failed: the old list is shown and said to be old; an outright error says nothing here.
    expect(refreshNote({ models: ms, listedAt: now - 86_400_000 }, now, "Jev")).toMatch(/^Couldn't list Jev's models again/);
    expect(refreshNote({ models: [], error: "bad key" }, now)).toBe("");
  });
});
