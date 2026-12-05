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
import { Notifier, type Notice } from "../src/host/notifier.js";
import { defineConnector, defineProvider, defineWorker, type IntakeItem } from "../src/sdk/index.js";

/** A signed-out provider never fails over: its work waits, you're told, and Sign in lets it go on. */

const st = { signedIn: false, tickets: [] as IntakeItem[], asked: [] as string[], signIns: 0 };

const tickets = defineConnector({
  kind: "connector",
  type: "s-tickets",
  title: "Tickets",
  create: () => ({ tools: () => [], call: async () => ({}), intake: { poll: async () => ({ items: st.tickets, cursor: null }) } }),
});
const err = (code: string, m: string) => Object.assign(new Error(m), { code });
const main = defineProvider({
  kind: "provider",
  type: "s-main",
  title: "Main",
  create: () => ({
    ask: async () => {
      if (!st.signedIn) throw err("signed_out", "not logged in");
      st.asked.push("main");
      return { value: { kind: "ready", type: "doc" }, usage: { costSource: "vendor" as const, costUsd: 0 } };
    },
    status: async () => (st.signedIn ? { ok: true } : { ok: false, detail: "not logged in" }),
    signIn: async () => {
      st.signIns++;
      st.signedIn = true;
    },
  }),
});
const spare = defineProvider({
  kind: "provider",
  type: "s-spare",
  title: "Spare",
  create: () => ({
    ask: async () => {
      st.asked.push("spare");
      return { value: { kind: "ready", type: "doc" }, usage: { costSource: "vendor" as const, costUsd: 0 } };
    },
  }),
});
const triage = defineWorker({
  kind: "worker",
  name: "s-triage",
  title: "T",
  role: "triage",
  triage: async (_w, ctx) => {
    await ctx.ai.ask({ prompt: "x", schema: (z) => z.object({ kind: z.string(), type: z.string() }) });
    return { kind: "ready", type: "doc", description: "d" };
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

describe("signed-out provider", () => {
  it("holds work without failing over, tells you, and Sign in lets it go on", async () => {
    Object.assign(st, { signedIn: false, tickets: [{ ref: "T1", title: "One", body: "b", version: "1" }], asked: [], signIns: 0 });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-signin-"));
    dirs.push(dir);
    const db = new DatabaseSync(path.join(dir, "t.db"));
    dbs.push(db);
    const clock = { now: Date.parse("2026-12-05T15:00:00Z") };
    const r = new Registry();
    for (const m of [tickets, main, spare, triage]) r.register(m);
    const notices: Notice[] = [];
    let notifier: Notifier | undefined;
    const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), clock: () => clock.now, publish: (t, d) => notifier?.onTopic(t, d) });
    const s = e.store;
    notifier = new Notifier(s, (n) => notices.push(n), () => clock.now);
    s.putConfig("connector", { id: "tickets", name: "Tickets", type: "s-tickets", config: {}, enabled: true });
    s.putConfig("provider", { id: "main", name: "Main", type: "s-main", config: {}, isDefault: true, failover: [{ to: "spare", tasks: [], switchBack: true }] });
    s.putConfig("provider", { id: "spare", name: "Spare", type: "s-spare", config: {}, isDefault: false, failover: [] });
    s.putConfig("worker", { id: "triage", name: "triage", role: "triage", module: "s-triage", config: {}, grants: [{ connector: "tickets", access: "read" }], accepts: [], automation: true, enabled: true, cap: 1, priority: 0, intervalSec: 60 });
    s.putConfig("pipeline", { id: "p", name: "P", automation: true, intake: [{ connector: "tickets", query: {}, intervalSec: 60 }], triage: "triage", routes: [], retries: [60], expected: {} });
    const settle = async () => {
      for (let i = 0; i < 6; i++) {
        e.tick();
        await e.idle();
      }
    };
    const cmd = async (name: string, args: object = {}) => {
      const res = (await dispatch(engineCommands({ engine: e, home: "", modulesDir: "", reloadModules: async () => {} }), name, args, { origin: "ui" })) as any;
      if (!res.ok) throw new Error(res.error.message);
      return res.result;
    };

    clock.now += 61_000;
    await settle();
    const w = s.listWork()[0]!;
    expect(st.asked).toEqual([]); // the spare was never used
    expect(w.attempts).toBe(0); // a hold uses no retry
    expect(s.timeline(w.id).at(-1)).toMatchObject({ kind: "hold" });
    expect(s.work(w.id)!.not_before).toBeGreaterThan(clock.now);

    const att = (await cmd("engine.attention")) as { key: string; signIn?: boolean }[];
    expect(att.find((a) => a.key === "provider:main")).toMatchObject({ signIn: true });
    notifier.flush();
    expect(notices.at(-1)).toMatchObject({ title: "Night Shift needs you", page: "overview" });
    expect(notices.at(-1)!.body).toMatch(/Sign in to Main/);

    expect(await cmd("provider.sign-in", { name: "main" })).toMatchObject({ ok: true });
    expect(st.signIns).toBe(1);
    expect(s.work(w.id)!.not_before).toBeNull();
    await settle();
    expect(st.asked).toEqual(["main"]);
    expect(s.work(w.id)!.stage).not.toBe("intake");
    notifier.stop();
  });
});
