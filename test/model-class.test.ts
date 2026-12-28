import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ADVISOR_TOOL, Engine, IMAGE_MAX_CALLS, IMAGE_TOOL } from "../src/core/engine.js";
import { BRIDGE_SERVER } from "../src/core/bridge.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { PipelineConfig } from "../src/core/graph.js";
import { imagePath } from "../src/core/image-tool.js";
import { Registry } from "../src/core/modules.js";
import { chainDoes, defaultClass } from "../src/shared/plan.js";
import { defineConnector, defineProvider, type ImageRequest, type ProviderRunRequest } from "../src/sdk/index.js";

/** A step's Model class (whose chain does it), its own model in front of that chain, and the make_image tool. */

let calls: { provider: string; kind: string; model?: string }[] = [];
let runs: ProviderRunRequest[] = [];
let drawn: ImageRequest[] = [];
let during: ((req: ProviderRunRequest, token: string | undefined) => Promise<void>) | null = null;
let mime = "image/png";

const agent = defineProvider({
  kind: "provider",
  type: "agent-ai",
  title: "Agent",
  create: (c) => ({
    run: async (req) => {
      calls.push({ provider: c.id, kind: "run", model: req.model });
      runs.push(req);
      await during?.(req, req.mcpServers[BRIDGE_SERVER]?.env?.NIGHT_SHIFT_BRIDGE_TOKEN);
      return { text: req.tools.length ? "built" : '{"output":"yes","reason":"r"}', sessionId: req.sessionId };
    },
    ask: async (req) => {
      calls.push({ provider: c.id, kind: "ask", model: req.model });
      const props = (req.jsonSchema as { properties: Record<string, unknown> }).properties;
      return { value: "choice" in props ? { choice: "yes" } : "result" in props ? { result: "r" } : "items" in props ? { items: [] } : { output: "yes", reason: "r" }, model: req.model ?? "m" };
    },
  }),
});
const painter = defineProvider({
  kind: "provider",
  type: "paint-ai",
  title: "Painter",
  create: (c) => ({
    ask: async (req) => {
      calls.push({ provider: c.id, kind: "ask", model: req.model });
      return { value: { result: "from the painter" } };
    },
    listModels: async () => [{ id: "brush", capabilities: ["image-generation"] }],
    generateImage: async (req) => {
      drawn.push(req);
      if (req.prompt === "fail") throw new Error("no paint");
      return { images: [{ base64: Buffer.from(`picture ${drawn.length}`).toString("base64"), mime }], model: req.model };
    },
  }),
});
const notes = defineConnector({
  kind: "connector",
  type: "fake-notes",
  title: "Notes",
  intakeQuery: (z) => z.object({}),
  create: () => ({
    tools: () => [{ name: "read", access: "read", description: "Reads a note", input: (z) => z.object({}) }],
    call: async () => ({ text: "a note" }),
    intake: { poll: async () => ({ items: [{ ref: "1", title: "Make it", body: "x", version: "1" }], cursor: null }) },
  }),
});

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  ((dirs = []), (dbs = []), (calls = []), (runs = []), (drawn = []), (during = null), (mime = "image/png"));
});

const TEXT = { kind: "build", mode: "text" };
const AGENT = { kind: "build", mode: "agent" };
const DECIDE = { kind: "decision", method: "ai", outputs: ["yes", "no"] };

function setup(step: Record<string, unknown>, chains: Record<string, object[]> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-class-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const reg = new Registry();
  for (const m of [agent, painter, notes]) reg.register(m);
  const e = new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => Date.now(), bridge: () => ({ command: "bridge", args: [], env: {} }) });
  const s = e.store;
  s.putConfig("connector", { id: "notes", name: "Notes", type: "fake-notes", config: {}, enabled: true });
  for (const [id, type] of [["main", "agent-ai"], ["big", "agent-ai"], ["paint", "paint-ai"]] as const) s.putConfig("provider", { id, name: id, type, config: {}, isDefault: id === "main" });
  s.setSetting("models.routing", { default: [{ provider: "main", model: "std" }], ...chains });
  const p = PipelineConfig.parse({
    id: "p",
    name: "Test",
    running: true,
    retries: [],
    triggers: [{ id: "in", kind: "connector", connector: "notes", intervalSec: 60 }],
    steps: [{ id: "s", name: "Step", prompt: "Do {{title}}", ...step }],
    edges: [{ from: "in", to: "s" }],
  });
  s.putConfig("pipeline", p);
  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      e.tick();
      await e.idle();
    }
  };
  const errors = () => e.check(p).filter((x) => x.level === "error").map((x) => x.message);
  const item = () => s.listWork({ limit: 1 })[0]!;
  return { e, s, p, settle, errors, item, ai: () => s.aiCalls(item().id) as any[] };
}

describe("Model class", () => {
  it.each([
    ["a text AI Work step", TEXT, "ask"],
    ["an agent AI Work step", AGENT, "run"],
    ["an AI Decide step", DECIDE, "ask"],
    ["an AI Decide step that reads connections", { ...DECIDE, grants: [{ connector: "notes" }] }, "run"],
    ["an AI Decision Maker", { ...DECIDE, method: "decider" }, "ask"],
  ])("%s uses its class's chain, and is recorded as that job", async (_n, step, kind) => {
    const t = setup({ ...step, modelClass: "quick" }, { quick: [{ provider: "big", model: "fast" }] });
    await t.settle();
    expect(calls).toEqual([{ provider: "big", kind, model: "fast" }]);
    expect(t.ai()[0]).toMatchObject({ task: "quick", ok: 1 });
  });

  it("left out, the kind of step decides, as before", async () => {
    const t = setup(DECIDE, { understand: [{ provider: "big", model: "u" }], build: [{ provider: "big", model: "b" }] });
    await t.settle();
    expect(calls).toEqual([{ provider: "big", kind: "ask", model: "u" }]);
  });

  describe("an AI Decide step that reads connections", () => {
    const READS = { ...DECIDE, grants: [{ connector: "notes" }] };
    const build = [{ provider: "main", model: "b" }];

    it("goes by Reading new items, past accounts that can't run agents", async () => {
      const t = setup(READS, { understand: [{ provider: "paint", model: "p" }, { provider: "big", model: "u" }], build });
      await t.settle();
      expect(calls).toEqual([{ provider: "big", kind: "run", model: "u" }]);
      expect(t.ai()[0]).toMatchObject({ task: "understand", ok: 1 });
    });

    it.each([
      ["none of its accounts can run agents", [{ provider: "paint", model: "p" }]],
      ["it's turned off", []],
    ])("goes by Building when %s", async (_n, understand) => {
      const t = setup(READS, { understand, build });
      await t.settle();
      expect(calls).toEqual([{ provider: "main", kind: "run", model: "b" }]);
      expect(t.ai()[0]).toMatchObject({ task: "build" });
    });

    it("waits for an account that can but is held, rather than going by Building", async () => {
      const t = setup(READS, { understand: [{ provider: "big", model: "u" }], build });
      t.s.setSetting("provider.paused.big", Date.now() + 3_600_000);
      await t.settle();
      expect(calls).toEqual([]);
      expect(t.e.runs.branches(t.item().id)[0]).toMatchObject({ status: "ready", attempts: 0 });
    });

    it("a class of its own wins, and AI Work that reads connections stays with Building", async () => {
      const chains = { understand: [{ provider: "big", model: "u" }], build, quick: [{ provider: "big", model: "q" }] };
      await setup({ ...READS, modelClass: "quick" }, chains).settle();
      await setup({ ...TEXT, grants: READS.grants }, chains).settle();
      expect(calls.map((c) => c.model).slice(0, 2)).toEqual(["q", "b"]);
    });

    it("the editor names the same class", () => {
      expect(defaultClass(READS)).toBe("understand");
      expect(defaultClass(READS, () => false)).toBe("build");
      expect(defaultClass(DECIDE, () => false)).toBe("understand");
      expect(defaultClass({ ...READS, method: "decider" })).toBe("decide");
      expect(defaultClass({ ...TEXT, grants: READS.grants })).toBe("build");
    });
  });

  it("Decisions is only for an AI Decision Maker", () => {
    for (const s of [TEXT, AGENT, DECIDE]) expect(setup({ ...s, modelClass: "decide" }).errors().join()).toMatch(/only for AI Decision Maker/);
    expect(setup({ ...DECIDE, method: "decider", modelClass: "decide" }).errors()).toEqual([]);
  });

  it("the check reports a class nothing does", () => {
    expect(setup({ ...TEXT, modelClass: "advisor" }).errors().join()).toMatch(/Advisor, which has no model yet/);
    expect(setup({ ...TEXT, modelClass: "advisor" }, { advisor: [{ provider: "big" }] }).errors()).toEqual([]);
    expect(setup({ ...TEXT, modelClass: "quick" }, { quick: [] }).errors().join()).toMatch(/turned off/);
  });

  it("a step done by the Advisor has no advisor to ask", async () => {
    const t = setup({ ...AGENT, modelClass: "advisor" }, { advisor: [{ provider: "big", model: "best" }] });
    await t.settle();
    expect(calls).toEqual([{ provider: "big", kind: "run", model: "best" }]);
    expect(runs[0]!.system ?? "").not.toContain(ADVISOR_TOOL);
  });

  it("Images: the work goes to a model that can do it, else on to Building's", async () => {
    for (const step of [AGENT, TEXT]) {
      calls = [];
      const t = setup({ ...step, modelClass: "image" }, { image: [{ provider: "paint", model: "brush" }], build: [{ provider: "big", model: "b" }] });
      await t.e.ai.models("paint");
      await t.settle();
      expect(calls).toEqual([{ provider: "big", kind: step === AGENT ? "run" : "ask", model: "b" }]);
    }
    calls = [];
    const t = setup({ ...AGENT, modelClass: "image" }, { image: [{ provider: "paint", model: "brush" }, { provider: "main", model: "artist" }], build: [{ provider: "big" }] });
    await t.settle();
    expect(calls[0]).toMatchObject({ provider: "main", model: "artist" });
  });

  it("the picker knows which chains can do a step", () => {
    const models = { a: { name: "A", type: "x", models: [{ id: "pic", capabilities: ["image-generation"] }, { id: "ag", capabilities: ["agent", "ask"] }] } };
    const agent = (c: string[]) => c.includes("agent");
    expect(chainDoes([{ provider: "a", model: "pic" }], models, agent)).toBe(false);
    expect(chainDoes([{ provider: "a", model: "pic" }, { provider: "a", model: "ag" }], models, agent)).toBe(true);
    expect(chainDoes([{ provider: "a", model: "pic" }], null, agent)).toBe(true);
  });
});

describe("a model to try first", () => {
  const chains = { build: [{ provider: "main", model: "std" }, { provider: "big", model: "b" }] };

  it("is used while it can be", async () => {
    const t = setup({ ...TEXT, model: "big/special" }, chains);
    await t.settle();
    expect(calls).toEqual([{ provider: "big", kind: "ask", model: "special" }]);
  });

  it("gone from the account's list or signed out: the class's chain takes over", async () => {
    const gone = setup({ ...TEXT, model: "big/old" }, chains);
    gone.s.setSetting("models.cache.big", { at: Date.now(), models: [{ id: "b", capabilities: ["ask"] }] });
    await gone.settle();
    expect(calls).toEqual([{ provider: "main", kind: "ask", model: "std" }]);
    calls = [];
    const out = setup({ ...TEXT, model: "big/special" }, chains);
    out.e.ai.problems.set("big", { at: 0, text: "not signed in" });
    const ask = (only?: boolean) => out.e.ai.askFull(out.e.routeOfModel("big/special", "build", only), { prompt: "x", schema: (z) => z.object({ result: z.string() }) }, { pipeline: "p", task: "build" });
    await ask();
    expect(calls).toEqual([{ provider: "main", kind: "ask", model: "std" }]);
    await expect(ask(true)).rejects.toMatchObject({ code: "signed_out" });
  });

  it("Only this model waits instead", async () => {
    const t = setup({ ...TEXT, model: "big/special", modelOnly: true }, chains);
    t.s.setSetting("provider.paused.big", Date.now() + 3_600_000);
    await t.settle();
    expect(calls).toEqual([]);
    expect(t.item().stage).toBe("running");
    expect(t.e.runs.branches(t.item().id)[0]).toMatchObject({ attempts: 0 });
  });
});

describe("the make_image tool", () => {
  const image = { image: [{ provider: "paint", model: "brush" }] };

  it("makes a picture with the Images job's model and saves it in the run's folder", async () => {
    const t = setup(AGENT, image);
    const said: string[] = [];
    let cwd = "";
    during = async (req, token) => {
      cwd = req.cwd;
      const make = async (a: object) => said.push(String(await t.e.bridges.call(token, IMAGE_TOOL, a).catch((e: Error) => `error: ${e.message}`)));
      fs.writeFileSync(path.join(cwd, "mine.png"), "keep me");
      await make({ prompt: "an otter", file: "art/otter.png", shape: "landscape" });
      await make({ prompt: "a better otter", file: "art/otter.png" });
      await make({ prompt: "x", file: "mine.png" });
      await make({ prompt: "x", file: "../out.png" });
      await make({ prompt: "x", file: ".git/hooks/a.png" });
      mime = "image/jpeg";
      await make({ prompt: "x", file: "photo.png" });
    };
    await t.settle();
    expect(runs[0]!.allowedTools).toContain(`mcp__${BRIDGE_SERVER}__${IMAGE_TOOL}`);
    expect(runs[0]!.system).toContain(IMAGE_TOOL);
    expect(drawn[0]).toMatchObject({ prompt: "an otter", model: "brush", size: "1536x1024", format: "png" });
    // Its own picture is replaced; a file it didn't make isn't.
    expect(fs.readFileSync(path.join(cwd, "art/otter.png"), "utf8")).toBe("picture 2");
    expect(fs.readFileSync(path.join(cwd, "mine.png"), "utf8")).toBe("keep me");
    expect(fs.existsSync(path.join(cwd, "mine-2.png"))).toBe(true);
    expect(said[3]).toMatch(/isn't a file name in your folder/);
    expect(said[4]).toMatch(/isn't a file name in your folder/);
    expect(fs.existsSync(path.join(cwd, "photo.jpg"))).toBe(true);
    expect(drawn).toHaveLength(4);
    const made = t.ai().filter((c) => c.kind === "image");
    expect(made).toHaveLength(4);
    expect(made[0]).toMatchObject({ task: "image", provider: "paint" });
    expect(t.s.timeline(t.item().id).some((x) => String(x.text ?? "").includes("made an image with brush"))).toBe(true);
  });

  it("stops at the most images a run may ask for, failed ones included", async () => {
    const t = setup(AGENT, image);
    let last = "";
    during = async (_req, token) => {
      for (let i = 0; i <= IMAGE_MAX_CALLS; i++) await t.e.bridges.call(token, IMAGE_TOOL, { prompt: "fail" }).catch((e: Error) => (last = e.message));
    };
    await t.settle();
    expect(drawn).toHaveLength(IMAGE_MAX_CALLS);
    expect(last).toMatch(/the most it may/);
  });

  it.each([
    ["the Images job has no chain of its own", AGENT, {}],
    ["no account in it makes pictures", AGENT, { image: [{ provider: "main" }] }],
    ["the step's tools only read", { ...AGENT, tools: ["Read", "Grep"] }, image],
  ])("isn't offered when %s", async (_n, step, chains) => {
    const t = setup(step, chains as Record<string, object[]>);
    await t.settle();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.mcpServers).toEqual({});
  });

  it("doesn't follow a link out of the folder", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ns-img-"));
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "ns-out-"));
    dirs.push(root, out);
    fs.symlinkSync(out, path.join(root, "link"), "junction");
    expect(() => imagePath(root, "link/a.png")).toThrow(/leads out/);
    expect(imagePath(root, "new/deep/a.png")).toBe(path.join(root, "new", "deep", "a.png"));
  });
});

describe("AI triggers", () => {
  it("keep the class and its settings in the pipeline file, and refuse Decisions", () => {
    const t = setup(TEXT, { quick: [{ provider: "big" }] });
    const trig = (modelClass: string) => PipelineConfig.parse({ ...t.p, triggers: [{ id: "in", kind: "ai", prompt: "Ideas", everySec: 3600, modelClass }] });
    expect(trig("quick").triggers[0]!.modelClass).toBe("quick");
    expect(t.e.check(trig("quick")).filter((x) => /Model class/.test(x.message))).toEqual([]);
    expect(t.e.check(trig("decide")).some((x) => /only for AI Decision Maker/.test(x.message))).toBe(true);
    expect(() => trig("nonsense")).toThrow();
  });
});
