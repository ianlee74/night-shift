import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import {
  defineConnector,
  defineProvider,
  defineWorker,
  type IntakeItem,
} from "../src/sdk/index.js";

/** Verify chat: a message resumes the build's own session; the reply streams and lands on the timeline. */

const st = {
  runs: [] as {
    prompt: string;
    sessionId: string;
    resume: boolean;
    cwd: string;
  }[],
  hang: false,
};
const tickets = defineConnector({
  kind: "connector",
  type: "vc-tickets",
  title: "Tickets",
  create: () => ({
    tools: () => [],
    call: async () => ({}),
    intake: {
      poll: async () => ({
        items: [
          { ref: "T1", title: "One", body: "b", version: "1" },
        ] as IntakeItem[],
        cursor: null,
      }),
    },
  }),
});
const provider = defineProvider({
  kind: "provider",
  type: "vc-ai",
  title: "AI",
  create: () => ({
    ask: async () => ({
      value: {},
      usage: { costSource: "vendor" as const, costUsd: 0 },
    }),
    run: async (req) => {
      st.runs.push({
        prompt: req.prompt,
        sessionId: req.sessionId,
        resume: req.resume,
        cwd: req.cwd,
      });
      req.onEvent({ type: "text", text: `answer to ${req.prompt}` });
      if (st.hang)
        await new Promise((_r, rej) => {
          const stop = () =>
            rej(Object.assign(new Error("stopped"), { code: "aborted" }));
          if (req.signal.aborted) stop();
          req.signal.addEventListener("abort", stop);
        });
      return {
        text: `answer to ${req.prompt}`,
        sessionId: req.sessionId,
        model: "m",
        usage: { costSource: "vendor" as const, costUsd: 0 },
      };
    },
  }),
});
const triage = defineWorker({
  kind: "worker",
  name: "vc-triage",
  title: "T",
  role: "triage",
  triage: async (w) => ({
    kind: "ready",
    type: "doc",
    description: w.description,
  }),
});
const builder = defineWorker({
  kind: "worker",
  name: "vc-builder",
  title: "B",
  role: "builder",
  build: async (_w, ctx) => {
    await ctx.ai.run({ prompt: "build it" });
    return {
      kind: "done",
      result: { kind: "doc", data: {} },
      verify: { reason: "Look at it", checklist: [] },
    };
  },
});

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

async function setup() {
  Object.assign(st, { runs: [], hang: false });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-vchat-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const events: any[] = [];
  const r = new Registry();
  for (const m of [tickets, provider, triage, builder]) r.register(m);
  const e = new Engine({
    db,
    home: dir,
    registry: r,
    secrets: new MemorySecrets(),
    clock: () => 1_000_000,
    publish: (t, d) => t === "run.event" && events.push(d),
  });
  const s = e.store;
  s.putConfig("connector", {
    id: "tickets",
    name: "Tickets",
    type: "vc-tickets",
    config: {},
    enabled: true,
  });
  s.putConfig("provider", {
    id: "ai",
    name: "AI",
    type: "vc-ai",
    config: {},
    isDefault: true,
  });
  const w = (id: string, role: string, module: string, extra: object = {}) =>
    s.putConfig("worker", {
      id,
      name: id,
      role,
      module,
      config: {},
      grants: [],
      accepts: [],
      automation: true,
      enabled: true,
      cap: 1,
      priority: 0,
      intervalSec: 60,
      ...extra,
    });
  w("triage", "triage", "vc-triage", {
    grants: [{ connector: "tickets", access: "read" }],
  });
  w("builder", "builder", "vc-builder", { accepts: [{ type: "doc" }] });
  s.putConfig("pipeline", {
    id: "p",
    name: "Docs",
    automation: true,
    intake: [{ connector: "tickets", query: {}, intervalSec: 60 }],
    triage: "triage",
    routes: [{ type: "doc" }],
    retries: [60],
    expected: {},
  });
  for (let i = 0; i < 8; i++) (e.tick(), await e.idle());
  const id = s.listWork()[0]!.id;
  expect(s.work(id)!.stage).toBe("verifying");
  const build = st.runs[0]!;
  const cmd = async (name: string, args: object) => {
    const res = (await dispatch(
      engineCommands({
        engine: e,
        home: "",
        modulesDir: "",
        reloadModules: async () => {},
      }),
      name,
      args,
      { origin: "ui" },
    )) as any;
    if (!res.ok) throw new Error(res.error.message);
    return res.result;
  };
  return { e, s, id, build, events, cmd };
}

describe("verify chat", () => {
  it("resumes the build's session, streams the reply, and blocks approve until it's in", async () => {
    const { e, s, id, build, events, cmd } = await setup();

    await expect(cmd("verify.chat", { id, text: "  " })).rejects.toThrow(
      /Write a message/,
    );
    expect(await cmd("verify.chat", { id, text: "Why blue?" })).toEqual({
      session: build.sessionId,
    });
    await e.idle();
    expect(st.runs[1]).toEqual({
      prompt: "Why blue?",
      sessionId: build.sessionId,
      resume: true,
      cwd: build.cwd,
    });
    expect(
      events.some(
        (x) => x.workId === id && x.chat && x.text === "answer to Why blue?",
      ),
    ).toBe(true);
    const tl = s.timeline(id).map((t) => t.text);
    expect(tl).toContain("You asked: Why blue?");
    expect(tl).toContain("Reply: answer to Why blue?");
    expect(s.work(id)!.stage).toBe("verifying");

    // While a reply is coming, approve and a second message wait; Stop ends it.
    st.hang = true;
    await cmd("verify.chat", { id, text: "Make it red" });
    expect(e.isChatting(id)).toBe(true);
    await expect(cmd("verify.approve", { id })).rejects.toThrow(
      /still answering/,
    );
    await expect(cmd("verify.chat", { id, text: "again" })).rejects.toThrow(
      /still answering/,
    );
    expect(await cmd("verify.chat-stop", { id })).toEqual({ stopped: true });
    await e.idle();
    expect(e.isChatting(id)).toBe(false);
    expect(s.timeline(id).at(-1)!.text).toBe("You stopped the reply.");
    await cmd("verify.approve", { id });
    expect(s.work(id)!.stage).not.toBe("verifying");
  });

  it("cancelling the work stops a reply that's still coming", async () => {
    const { e, s, id, cmd } = await setup();
    st.hang = true;
    await cmd("verify.chat", { id, text: "Make it red" });
    expect(e.isChatting(id)).toBe(true);
    await cmd("work.cancel", { id });
    await e.idle();
    expect(e.isChatting(id)).toBe(false);
    expect(s.work(id)!.stage).toBe("cancelled");
  });
});
