import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { defineConnector, defineProvider, type IntakeItem } from "../src/sdk/index.js";

/** Ask me chat: a message resumes the build's own session; the reply streams and lands on the timeline. */

const st = { runs: [] as { prompt: string; sessionId: string; resume: boolean; cwd: string }[], hang: false };
const tickets = defineConnector({
  kind: "connector",
  type: "vc-tickets",
  title: "Tickets",
  intakeQuery: (z) => z.object({}),
  create: () => ({
    tools: () => [],
    call: async () => ({}),
    intake: { poll: async () => ({ items: [{ ref: "T1", title: "One", body: "b", version: "1" }] as IntakeItem[], cursor: null }) },
  }),
});
const provider = defineProvider({
  kind: "provider",
  type: "vc-ai",
  title: "AI",
  create: () => ({
    ask: async () => ({ value: {}, usage: { costSource: "vendor" as const, costUsd: 0 } }),
    run: async (req) => {
      st.runs.push({ prompt: req.prompt, sessionId: req.sessionId, resume: req.resume, cwd: req.cwd });
      req.onEvent({ type: "text", text: `answer to ${req.prompt}` });
      if (st.hang)
        await new Promise((_r, rej) => {
          const stop = () => rej(Object.assign(new Error("stopped"), { code: "aborted" }));
          if (req.signal.aborted) stop();
          req.signal.addEventListener("abort", stop);
        });
      return { text: `answer to ${req.prompt}`, sessionId: req.sessionId, model: "m", usage: { costSource: "vendor" as const, costUsd: 0 } };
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

async function setup() {
  Object.assign(st, { runs: [], hang: false });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-achat-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const events: any[] = [];
  const r = new Registry();
  for (const m of [tickets, provider]) r.register(m);
  const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), clock: () => 1_000_000, publish: (t, d) => t === "run.event" && events.push(d) });
  const s = e.store;
  s.putConfig("connector", { id: "tickets", name: "Tickets", type: "vc-tickets", config: {}, enabled: true });
  s.putConfig("provider", { id: "ai", name: "AI", type: "vc-ai", config: {}, isDefault: true });
  s.putConfig(
    "pipeline",
    PipelineConfig.parse({
      id: "p",
      name: "Docs",
      running: true,
      triggers: [{ id: "in", kind: "connector", connector: "tickets", intervalSec: 60 }],
      steps: [
        { id: "build", name: "Build", kind: "build", mode: "agent", prompt: "build it" },
        { id: "check", name: "Check it", kind: "ask", question: "Look at it", session: "build", outputs: ["approved", "changes"] },
      ],
      edges: [
        { from: "in", to: "build" },
        { from: "build", to: "check" },
      ],
    }),
  );
  for (let i = 0; i < 8; i++) (e.tick(), await e.idle());
  const id = s.listWork()[0]!.id;
  expect(s.work(id)!.stage).toBe("needs_you");
  const build = st.runs[0]!;
  const table = engineCommands({ engine: e, home: "", modulesDir: "", reloadModules: async () => {} });
  const cmd = async (name: string, args: object) => {
    const res = (await dispatch(table, name, args, { origin: "ui" })) as any;
    if (!res.ok) throw new Error(res.error.message);
    return res.result;
  };
  const needsId = () => s.listNeeds({ open: true, workId: id })[0]!.id;
  return { e, s, id, build, events, cmd, needsId };
}

describe("Ask me chat", () => {
  it("resumes the build's session, streams the reply, and answers once it's in", async () => {
    const { e, s, id, build, events, cmd, needsId } = await setup();

    await expect(cmd("ask.chat", { id, text: "  " })).rejects.toThrow(/Write a message/);
    expect(await cmd("ask.chat", { id, text: "Why blue?" })).toEqual({ session: build.sessionId });
    await e.idle();
    expect(st.runs[1]).toEqual({ prompt: "Why blue?", sessionId: build.sessionId, resume: true, cwd: build.cwd });
    expect(events.some((x) => x.workId === id && x.chat && x.text === "answer to Why blue?")).toBe(true);
    const tl = s.timeline(id).map((t) => t.text);
    expect(tl).toContain("You asked: Why blue?");
    expect(tl).toContain("Reply: answer to Why blue?");
    expect(s.work(id)!.stage).toBe("needs_you");

    // While a reply is coming, a second message waits; Stop ends it.
    st.hang = true;
    await cmd("ask.chat", { id, text: "Make it red" });
    expect(e.isChatting(id)).toBe(true);
    await expect(cmd("ask.chat", { id, text: "again" })).rejects.toThrow(/still answering/);
    expect(await cmd("ask.chat-stop", { id })).toEqual({ stopped: true });
    await e.idle();
    expect(e.isChatting(id)).toBe(false);
    expect(s.timeline(id).at(-1)!.text).toBe("You stopped the reply.");
    await cmd("needs.answer", { id: needsId(), choice: "approved" });
    await e.idle();
    expect(s.work(id)!.stage).toBe("done");
  });

  it("refuses an answer while a reply is still coming", async () => {
    const { cmd, id, needsId } = await setup();
    st.hang = true;
    await cmd("ask.chat", { id, text: "Make it red" });
    await expect(cmd("needs.answer", { id: needsId(), choice: "approved" })).rejects.toThrow(/still coming/);
  });

  it("cancelling the work stops a reply that's still coming", async () => {
    const { e, s, id, cmd } = await setup();
    st.hang = true;
    await cmd("ask.chat", { id, text: "Make it red" });
    expect(e.isChatting(id)).toBe(true);
    await cmd("work.cancel", { id });
    await e.idle();
    expect(e.isChatting(id)).toBe(false);
    expect(s.work(id)!.stage).toBe("cancelled");
  });
});
