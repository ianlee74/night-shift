import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ADVISOR_MAX_CALLS, ADVISOR_TOOL, Engine } from "../src/core/engine.js";
import { BRIDGE_SERVER } from "../src/core/bridge.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { JOBS, withFirst } from "../src/shared/plan.js";
import { defineConnector, defineProvider, type AskRequest, type ProviderRunRequest } from "../src/sdk/index.js";

/**
 * The Advisor job: opt-in (no chain of its own, no advisor), and agent runs get an ask_advisor tool
 * through the bridge that answers from the Advisor job's chain, never the step's own model.
 */

let engine: Engine;
let runs: ProviderRunRequest[] = [];
let asked: { provider: string; req: AskRequest }[] = [];
/** What the fake agent does during its run, with its bridge token. */
let during: ((token: string | undefined) => Promise<void>) | null = null;

const fake = (type: string) =>
  defineProvider({
    kind: "provider",
    type,
    title: type,
    create: () => ({
      run: async (req) => {
        runs.push(req);
        await during?.(req.mcpServers[BRIDGE_SERVER]?.env?.NIGHT_SHIFT_BRIDGE_TOKEN);
        return { text: "built", sessionId: req.sessionId };
      },
      ask: async (req) => {
        asked.push({ provider: type, req });
        return { value: { advice: `use a map (${type})` }, model: req.model ?? "m" };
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
  dirs = [];
  dbs = [];
  runs = [];
  asked = [];
  during = null;
});

function setup(step: Record<string, unknown> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-advisor-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const reg = new Registry();
  for (const m of [fake("worker-ai"), fake("big-ai"), notes]) reg.register(m);
  engine = new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => Date.now(), bridge: () => ({ command: "bridge", args: [], env: {} }) });
  const s = engine.store;
  s.putConfig("connector", { id: "notes", name: "Notes", type: "fake-notes", config: {}, enabled: true });
  s.putConfig("provider", { id: "small", name: "Small", type: "worker-ai", config: {}, isDefault: true });
  s.putConfig("provider", { id: "big", name: "Big", type: "big-ai", config: {}, isDefault: false });
  s.putConfig("pipeline", {
    id: "p",
    name: "Test",
    running: true,
    retries: [],
    triggers: [{ id: "in", kind: "connector", connector: "notes", intervalSec: 60 }],
    steps: [{ id: "build", name: "Build", kind: "build", mode: "agent", prompt: "Make {{title}}", ...step }],
    edges: [{ from: "in", to: "build" }],
  } as never);
  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      engine.tick();
      await engine.idle();
    }
  };
  return { e: engine, s, settle };
}

describe("the advisor job", () => {
  it("is opt-in: with no chain of its own it doesn't use Most work's", () => {
    const { e } = setup();
    expect(e.ai.chain("default")).toEqual([{ provider: "small" }]);
    expect(e.ai.chain("advisor")).toEqual([]);
    e.ai.setRouting("advisor", [{ provider: "big", model: "best" }]);
    expect(e.ai.chain("advisor")).toEqual([{ provider: "big", model: "best" }]);
    expect(JOBS.find((j) => j.task === "advisor")?.optIn).toBe(true);
  });

  it("Plan's pick for the advisor doesn't copy Most work's fallbacks", () => {
    const def = [{ provider: "a" }, { provider: "b" }];
    expect(withFirst("advisor", { provider: "c" }, { default: def }, { default: def, advisor: [] })).toEqual([{ provider: "c" }]);
    expect(withFirst("summarize", { provider: "c" }, { default: def }, { default: def, summarize: def })).toEqual([{ provider: "c" }, { provider: "b" }]);
  });

  it("no advisor set: agent runs get no tool and no bridge", async () => {
    const t = setup();
    await t.settle();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.mcpServers).toEqual({});
    expect(runs[0]!.system ?? "").not.toContain(ADVISOR_TOOL);
  });

  it("an agent run asks the advisor through the bridge, on the Advisor job's chain, not the step's model", async () => {
    const t = setup({ model: "small/tiny", grants: [{ connector: "notes", access: "read" }] });
    t.e.ai.setRouting("advisor", [{ provider: "big", model: "best" }]);
    let answer: unknown;
    let names: string[] = [];
    during = async (token) => {
      names = (await t.e.bridges.list(token)).map((x) => x.name);
      answer = await t.e.bridges.call(token, ADVISOR_TOOL, { question: "Map or list?", context: "It's slow." });
    };
    await t.settle();
    expect(names).toEqual(["notes__read", ADVISOR_TOOL]);
    expect(runs[0]!.allowedTools).toContain(`mcp__${BRIDGE_SERVER}__${ADVISOR_TOOL}`);
    expect(runs[0]!.system).toContain(ADVISOR_TOOL);
    expect(answer).toBe("use a map (big-ai)");
    expect(asked).toHaveLength(1);
    expect(asked[0]!.req.model).toBe("best");
    expect(asked[0]!.req.prompt).toContain("Map or list?");
    expect(asked[0]!.req.prompt).toContain("It's slow.");
    const item = t.s.listWork({ limit: 5 })[0]!;
    expect(t.s.timeline(item.id).some((x) => String(x.text ?? "").includes("asked the advisor: Map or list?"))).toBe(true);
  });

  it("answers at most a few times a run, and only with a question", async () => {
    const t = setup();
    t.e.ai.setRouting("advisor", [{ provider: "big" }]);
    const errors: string[] = [];
    during = async (token) => {
      await t.e.bridges.call(token, ADVISOR_TOOL, {}).catch((e: Error) => errors.push(e.message));
      for (let i = 0; i <= ADVISOR_MAX_CALLS; i++) await t.e.bridges.call(token, ADVISOR_TOOL, { question: `q${i}` }).catch((e: Error) => errors.push(e.message));
    };
    await t.settle();
    expect(asked).toHaveLength(ADVISOR_MAX_CALLS);
    expect(errors[0]).toMatch(/question/);
    expect(errors[1]).toMatch(/answered/);
  });
});
