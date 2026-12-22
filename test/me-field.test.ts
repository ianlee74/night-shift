import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import type { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { defineConnector, defineProvider, type AskRequest, type IntakeItem } from "../src/sdk/index.js";

/** The `{{me}}` field: the login a connection is signed in as, filled in when a step that reads it runs. */

const LOGINS: Record<string, string> = { mea: "alice-bot", meb: "bob-bot" };
let st: { msgs: IntakeItem[]; replies: string[]; calls: { id: string; tool: string; input: any }[]; whoami: Record<string, number>; failWho: boolean; prompts: string[] };
beforeEach(() => {
  st = { msgs: [], replies: [], calls: [], whoami: {}, failWho: false, prompts: [] };
});

/** A connection that can say who it is: its id picks the login. */
const withWho = defineConnector({
  kind: "connector",
  type: "fake-who",
  title: "Fake who",
  replyable: true,
  intakeQuery: (z) => z.object({}),
  create: (ctx) => ({
    tools: () => [{ name: "assign", access: "write", description: "Assigns", input: (z) => z.object({ ref: z.string().optional(), logins: z.array(z.string()).optional() }) }],
    call: async (tool, input: any) => {
      st.calls.push({ id: ctx.id, tool, input });
      return {};
    },
    whoami: async () => {
      st.whoami[ctx.id] = (st.whoami[ctx.id] ?? 0) + 1;
      if (st.failWho) throw new Error("token expired");
      return LOGINS[ctx.id]!;
    },
    intake: { poll: async () => ({ items: st.msgs, cursor: null }) },
    reply: async (_origin, text) => {
      st.replies.push(text);
      return { ref: "r1" };
    },
  }),
});

/** A connection that can't say who it is. */
const plain = defineConnector({
  kind: "connector",
  type: "fake-plain",
  title: "Fake plain",
  replyable: true,
  intakeQuery: (z) => z.object({}),
  create: () => ({
    tools: () => [],
    call: async () => ({}),
    intake: { poll: async () => ({ items: st.msgs, cursor: null }) },
    reply: async (_origin, text) => {
      st.replies.push(text);
      return { ref: "r1" };
    },
  }),
});

const ai = defineProvider({
  kind: "provider",
  type: "fake-ai",
  title: "Fake AI",
  create: () => ({
    run: async (req) => ({ text: "ok", sessionId: req.sessionId, usage: { costUsd: 0, costSource: "vendor" } }),
    ask: async (req: AskRequest) => {
      st.prompts.push(req.prompt);
      return { value: { out: "fine" }, model: "fake-1", usage: { inputTokens: 1, outputTokens: 1, costUsd: 0, costSource: "vendor" } };
    },
  }),
});

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

function setup(origin: string, pipeline: Pick<PipelineConfig, "steps" | "edges">) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-me-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const reg = new Registry();
  for (const m of [withWho, plain, ai]) reg.register(m);
  const e = new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => new Date(2026, 5, 1, 9, 0, 0).getTime() });
  const s = e.store;
  s.putConfig("connector", { id: "mea", name: "A", type: "fake-who", config: {}, enabled: true });
  s.putConfig("connector", { id: "meb", name: "B", type: "fake-who", config: {}, enabled: true });
  s.putConfig("connector", { id: "plain", name: "Plain", type: "fake-plain", config: {}, enabled: true });
  s.putConfig("provider", { id: "ai", name: "AI", type: "fake-ai", config: {}, isDefault: true });
  s.putConfig("pipeline", { id: "p", name: "Test", running: true, retries: [], triggers: [{ id: "in", kind: "connector", connector: origin, intervalSec: 60 }], ...pipeline } as never);
  const settle = async () => {
    for (let i = 0; i < 10; i++) {
      e.tick();
      await e.idle();
    }
  };
  return { e, s, settle, item: () => s.listWork({ limit: 50 })[0]! };
}

const msg = (data: Record<string, unknown> = {}): IntakeItem => ({ ref: "1", title: "Hello", body: "body", version: "1", data });
const outputs = (t: ReturnType<typeof setup>) => t.e.runs.stepRuns(t.item().id).filter((r) => r.output && r.status !== "needs_you").map((r) => `${r.step}:${r.output}`);

describe("{{me}}", () => {
  it("fills a list in an Action's input, next to a typed login", async () => {
    const t = setup("mea", {
      steps: [{ id: "a", name: "Assign", kind: "action", connector: "mea", tool: "assign", input: { ref: "{{ref}}", logins: ["{{me}}", "octocat"] } }] as never,
      edges: [{ from: "in", to: "a" }],
    });
    st.msgs = [msg()];
    await t.settle();
    expect(st.calls.find((c) => c.tool === "assign")?.input.logins).toEqual(["alice-bot", "octocat"]);
  });

  it("is the login of the Action's own connection, not the item's", async () => {
    const t = setup("mea", {
      steps: [{ id: "a", name: "Assign", kind: "action", connector: "meb", tool: "assign", input: { logins: ["{{me}}"] } }] as never,
      edges: [{ from: "in", to: "a" }],
    });
    st.msgs = [msg()];
    await t.settle();
    expect(st.calls.find((c) => c.tool === "assign")).toMatchObject({ id: "meb", input: { logins: ["bob-bot"] } });
    expect(st.whoami).toEqual({ meb: 1 });
  });

  it("works in a Decide rule", async () => {
    const steps = [
      { id: "d", name: "Mine?", kind: "decision", method: "rule", rules: [{ if: "data.assignees contains me", then: "mine" }], else: "theirs", outputs: ["mine", "theirs"] },
      { id: "m", name: "Mine", kind: "action", function: "reply-to-source", input: { text: "mine" } },
      { id: "o", name: "Theirs", kind: "action", function: "reply-to-source", input: { text: "theirs" } },
    ] as never;
    const edges = [{ from: "in", to: "d" }, { from: "d", output: "mine", to: "m" }, { from: "d", output: "theirs", to: "o" }];
    const a = setup("mea", { steps, edges });
    st.msgs = [msg({ assignees: ["alice-bot"] })];
    await a.settle();
    expect(outputs(a)[0]).toBe("d:mine");
    const b = setup("mea", { steps, edges });
    st.msgs = [msg({ assignees: ["someone"] })];
    await b.settle();
    expect(outputs(b)[0]).toBe("d:theirs");
  });

  it("is in an AI prompt", async () => {
    const t = setup("mea", {
      steps: [{ id: "w", name: "Write", kind: "build", mode: "text", prompt: "Write as {{me}}", writes: { out: "text" } }] as never,
      edges: [{ from: "in", to: "w" }],
    });
    st.msgs = [msg()];
    await t.settle();
    expect(st.prompts.some((p) => p.includes("Write as alice-bot"))).toBe(true);
  });

  it("is in Reply text, and two steps share one lookup per use", async () => {
    const t = setup("mea", {
      steps: [
        { id: "r1", name: "One", kind: "action", function: "reply-to-source", input: { text: "Done by {{me}}" } },
        { id: "r2", name: "Two", kind: "action", function: "reply-to-source", input: { text: "Again {{ me }}" } },
      ] as never,
      edges: [{ from: "in", to: "r1" }, { from: "r1", to: "r2" }],
    });
    st.msgs = [msg()];
    await t.settle();
    expect(st.replies).toEqual(["Done by alice-bot", "Again alice-bot"]);
  });

  it("fails a step on a connection that can't say who it is, and takes the error output", async () => {
    const t = setup("plain", {
      steps: [
        { id: "r", name: "Reply", kind: "action", function: "reply-to-source", input: { text: "by {{me}}" } },
        { id: "e", name: "Oops", kind: "action", function: "reply-to-source", input: { text: "failed: {{error}}" } },
      ] as never,
      edges: [{ from: "in", to: "r" }, { from: "r", output: "error", to: "e" }],
    });
    st.msgs = [msg()];
    await t.settle();
    expect(st.replies).toHaveLength(1);
    expect(st.replies[0]).toContain(`{{me}} isn't available for "plain"`);
  });

  it("fails with a clear message when the lookup fails, and calls nothing", async () => {
    st.failWho = true;
    const t = setup("mea", {
      steps: [
        { id: "a", name: "Assign", kind: "action", connector: "mea", tool: "assign", input: { logins: ["{{me}}"] } },
        { id: "e", name: "Oops", kind: "action", function: "reply-to-source", input: { text: "failed: {{error}}" } },
      ] as never,
      edges: [{ from: "in", to: "a" }, { from: "a", output: "error", to: "e" }],
    });
    st.msgs = [msg()];
    await t.settle();
    expect(st.calls.filter((c) => c.tool === "assign")).toEqual([]);
    expect(st.replies[0]).toContain(`Couldn't find out who "mea" is signed in as, for {{me}}: token expired`);
  });

  it("makes no lookup for a step that doesn't read it", async () => {
    const t = setup("mea", {
      steps: [{ id: "r", name: "Reply", kind: "action", function: "reply-to-source", input: { text: "hi" } }] as never,
      edges: [{ from: "in", to: "r" }],
    });
    st.msgs = [msg()];
    await t.settle();
    expect(st.replies).toEqual(["hi"]);
    expect(st.whoami).toEqual({});
  });
});
