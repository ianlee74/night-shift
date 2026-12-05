import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { GrantError, MemorySecrets } from "../src/core/gateway.js";
import { hashDir, Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { defineConnector, defineProvider, defineWorker, type IntakeItem } from "../src/sdk/index.js";

/**
 * Core tests with fake connectors, workers and an AI provider. The clock is fake; `settle()` runs
 * ticks and waits for every step, so each test reads as a sequence of scheduler rounds.
 */

// ───────────── shared fake state, reset per test ─────────────
let st: {
  tickets: IntakeItem[];
  claimedElsewhere: Set<string>;
  issues: { ref: string; title: string }[];
  prs: number;
  notes: string[];
  buildFailures: number;
  gate: Promise<void> | null;
  issueGate: Promise<void> | null;
  badInput: boolean;
  released: string[];
  cleanups: number;
  renewed: string[];
  undone: string[];
  aiKind: string;
};
beforeEach(() => {
  st = { tickets: [], claimedElsewhere: new Set(), issues: [], prs: 0, notes: [], buildFailures: 0, gate: null, issueGate: null, badInput: false, released: [], renewed: [], undone: [], cleanups: 0, aiKind: "code" };
});

const tickets = defineConnector({
  kind: "connector",
  type: "fake-tickets",
  title: "Fake tickets",
  create: () => ({
    tools: () => [
      { name: "read_ticket", access: "read", description: "Reads a ticket" },
      { name: "add_note", access: "write", description: "Adds a note", input: (z) => z.object({ ref: z.string(), text: z.string() }) },
    ],
    call: async (tool, input: any) => {
      if (tool === "add_note") st.notes.push(`${input.ref}: ${input.text}`);
      return { ok: true };
    },
    intake: { poll: async () => ({ items: st.tickets, cursor: null }) },
    claimMethods: ["tag"],
    claim: async (ref) => !st.claimedElsewhere.has(ref),
    release: async (ref) => void st.released.push(ref),
    renew: async (ref) => void st.renewed.push(ref),
  }),
});

const repo = defineConnector({
  kind: "connector",
  type: "fake-repo",
  title: "Fake repo",
  create: () => ({
    tools: () => [
      { name: "read_issue", access: "read", description: "Reads an issue" },
      { name: "create_issue", access: "write", description: "Creates an issue", input: (z) => z.object({ title: z.string(), body: z.string() }) },
      { name: "open_pr", access: "write", description: "Opens a PR" },
      { name: "close_issue", access: "write", description: "Closes an issue", input: (z) => z.object({ ref: z.string() }) },
      { name: "close_pr", access: "write", description: "Closes a PR", input: (z) => z.object({ pr: z.number() }) },
    ],
    call: async (tool, input: any) => {
      if (tool === "create_issue") {
        if (st.issueGate) await st.issueGate;
        const ref = `#${st.issues.length + 1}`;
        st.issues.push({ ref, title: input.title });
        return { ref, url: `https://example.test/issues/${ref.slice(1)}`, title: input.title };
      }
      if (tool === "open_pr") return { pr: ++st.prs };
      if (tool === "close_issue" || tool === "close_pr") st.undone.push(`${tool} ${input.ref ?? input.pr}`);
      return {};
    },
  }),
});

const ai = defineProvider({
  kind: "provider",
  type: "fake-ai",
  title: "Fake AI",
  create: () => ({
    ask: async () => ({ value: { kind: st.aiKind }, model: "fake-1", usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, images: 0, costUsd: 0.001, costSource: "vendor" } }),
  }),
});

const triage = defineWorker({
  kind: "worker",
  name: "fake-triage",
  title: "Fake triage",
  role: "triage",
  triage: async (work, ctx) => {
    const ans = ctx.answers.at(-1);
    if (work.description.includes("question")) {
      if (!ans) return { kind: "needs_you", question: "Which kind?", choices: ["doc", "code"] };
      return { kind: "ready", type: ans.choice!, target: "repo", description: `chosen: ${ans.choice}` };
    }
    const c = await ctx.ai.ask<{ kind: string }>({ prompt: work.description, schema: (z) => z.object({ kind: z.enum(["code", "close"]) }) });
    if (c.kind === "close") return { kind: "close", reason: "not actionable" };
    if (!ans)
      return {
        kind: "needs_you",
        question: "Create an issue for this?",
        actions: [{ connector: "repo", tool: "create_issue", input: st.badInput ? { title: work.title } : { title: work.title, body: work.description }, summary: `Create issue "${work.title}"`, link: { role: "issue", undo: { tool: "close_issue", summary: "Close the issue" } } }],
      };
    if (ans.approved === false) return { kind: "close", reason: `rejected: ${ans.text ?? ""}` };
    return { kind: "ready", type: "code", target: "repo", description: `Fix: ${work.title}` };
  },
});

const builder = defineWorker({
  kind: "worker",
  name: "fake-builder",
  title: "Fake builder",
  role: "builder",
  build: async (work, ctx) => {
    if (st.gate) await st.gate;
    if (st.buildFailures > 0) {
      st.buildFailures--;
      throw new Error("build broke");
    }
    const pr = await ctx.once("pr", () => ctx.connectors.get("repo").call<{ pr: number }>("open_pr", {}));
    ctx.created({ connector: "repo", ref: `pr${pr.pr}`, role: "pr", undo: { tool: "close_pr", input: { pr: pr.pr }, summary: `Close PR ${pr.pr}` } });
    return { kind: "done", result: { kind: "pr", data: { pr: pr.pr, rework: work.rework } } };
  },
  undo: async () => {
    st.undone.push("builder's own undo");
    return ["reset the build"];
  },
  cleanup: async () => void st.cleanups++,
});

const outlet = defineWorker({ kind: "worker", name: "fake-outlet", title: "Fake outlet", role: "outlet", deliver: async () => ({ kind: "done", outcome: "delivered" }) });

const monitor = defineWorker({
  kind: "worker",
  name: "fake-monitor",
  title: "Fake monitor",
  role: "monitor",
  check: async (_work, ctx) => {
    const n = (ctx.state.get<number>("checks") ?? 0) + 1;
    ctx.state.set("checks", n);
    return n === 1 ? { kind: "rework", reason: "conflict" } : { kind: "done", outcome: "merged" };
  },
});

// ───────────── harness ─────────────
let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

function registry() {
  const r = new Registry();
  for (const m of [tickets, repo, ai, triage, builder, outlet, monitor]) r.register(m);
  return r;
}

const setup = (opts: Parameters<typeof setupWith>[0] = {}) => setupWith(opts);

function setupWith(opts: { workerAutomation?: boolean; pipelineAutomation?: boolean; builderCap?: number } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-core-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: 1_000_000 };
  const secrets = new MemorySecrets();
  const make = (database: DatabaseSync) => new Engine({ db: database, home: dir, registry: registry(), secrets, clock: () => clock.now });
  const e = make(db);
  const auto = opts.workerAutomation ?? true;
  const s = e.store;
  s.putConfig("connector", { id: "tickets", name: "Tickets", type: "fake-tickets", config: {}, enabled: true });
  s.putConfig("connector", { id: "repo", name: "Repo", type: "fake-repo", config: {}, enabled: true });
  s.putConfig("provider", { id: "ai", name: "AI", type: "fake-ai", config: {}, isDefault: true });
  const w = (id: string, role: string, module: string, extra: object = {}) =>
    s.putConfig("worker", { id, name: id, role, module, config: {}, grants: [], accepts: [], automation: auto, enabled: true, cap: 1, priority: 0, intervalSec: 60, ...extra });
  w("triage", "triage", "fake-triage", { grants: [{ connector: "tickets", access: "read" }, { connector: "repo", access: "write" }] });
  w("builder", "builder", "fake-builder", { grants: [{ connector: "repo", access: "write" }], accepts: [{ type: "code", target: "repo" }], cap: opts.builderCap ?? 1 });
  w("outlet", "outlet", "fake-outlet", { accepts: [{ type: "pr" }] });
  w("monitor", "monitor", "fake-monitor", { accepts: [{ type: "pr" }] });
  s.putConfig("pipeline", {
    id: "p",
    name: "Tickets to fixes",
    automation: opts.pipelineAutomation ?? true,
    intake: [{ connector: "tickets", query: {}, intervalSec: 60 }],
    triage: "triage",
    routes: [{ type: "code" }],
    retries: [60, 600],
    claim: { method: "tag" },
    expected: {},
  });
  const settle = async (rounds = 8) => {
    for (let i = 0; i < rounds; i++) {
      e.tick();
      await e.idle();
    }
  };
  return { e, s, db, dir, clock, settle, reopen: () => make(db) };
}

const ticket = (ref: string, body = "please fix the crash", version = "1"): IntakeItem => ({ ref, title: `Ticket ${ref}`, body, version });

// ───────────── tests ─────────────
describe("core scheduler", () => {
  it("renews open work's external claims every ten minutes until the work ends", async () => {
    const { e, s, settle, clock } = setup();
    st.tickets = [ticket("T1")];
    await settle();
    expect(s.listWork()[0]!.stage).toBe("needs_you");
    const first = st.renewed.length;
    clock.now += 5 * 60_000;
    await settle(2);
    expect(st.renewed.length).toBe(first); // not yet due
    clock.now += 6 * 60_000;
    await settle(2);
    expect(st.renewed.slice(first)).toEqual(["T1"]); // waiting on you still keeps the claim
    e.cancel(s.listWork()[0]!.id);
    await e.idle();
    clock.now += 11 * 60_000;
    await settle(2);
    expect(st.renewed.slice(first)).toEqual(["T1"]);
  });

  it("cancel undoes what the work made, newest first, and lists it beforehand", async () => {
    const { e, s, settle } = setup();
    st.tickets = [ticket("T1")];
    await settle();
    await e.approve(s.listNeeds({ open: true })[0]!.id);
    await settle(3); // built and delivered; the monitor's first check sends it back for rework
    const id = s.listWork()[0]!.id;
    expect(st.prs).toBe(1);
    const plan = e.undoPlan(id);
    expect(plan.undo.map((u) => u.summary)).toEqual(["Close the issue", "Close PR 1"]);
    if (s.work(id)!.stage === "done") throw new Error("finished before it could be cancelled");
    e.cancel(id);
    await e.idle();
    await settle(1);
    expect(st.undone).toEqual(["builder's own undo", "close_pr 1", "close_issue #1"]);
    expect(e.undoPlan(id).undo).toEqual([]);
    const tl = s.timeline(id).map((t: any) => t.text);
    expect(tl).toEqual(expect.arrayContaining(["Undone: Close PR 1", "Undone: Close the issue", "builder: reset the build"]));
  });

  it("runs the cross-system case: ticket → approved issue → build → deliver → monitor with one rework", async () => {
    const { e, s, settle, clock } = setup();
    st.tickets = [ticket("T1")];
    await settle();
    const [w] = s.listWork();
    expect(w!.stage).toBe("needs_you");
    const [n] = s.listNeeds({ open: true });
    expect(s.actions(n!.id)[0]!.status).toBe("pending");
    expect(st.issues).toHaveLength(0); // nothing is written before approval

    await e.approve(n!.id);
    await expect(e.approve(n!.id)).rejects.toThrow(/already approved/);
    expect(st.issues).toHaveLength(1);
    const links = s.view(s.work(w!.id)!).links;
    expect(links.find((l) => l.role === "issue")).toMatchObject({ connector: "repo", ref: "#1", created: true });

    await settle();
    let cur = s.work(w!.id)!;
    expect(cur.stage).toBe("monitoring");
    expect(cur.type).toBe("code");
    expect(cur.not_before).toBe(clock.now + 60_000);
    expect(st.prs).toBe(1);

    clock.now += 61_000;
    await settle(); // rework → building → (once: no second PR) → delivering → monitoring
    cur = s.work(w!.id)!;
    expect(cur.stage).toBe("monitoring");
    expect(JSON.parse(cur.result!).data.rework).toBe("conflict");
    expect(st.prs).toBe(1);

    clock.now += 61_000;
    await settle();
    cur = s.work(w!.id)!;
    expect(cur.stage).toBe("done");
    expect(cur.outcome).toBe("merged");
    expect(s.aiCalls(w!.id).length).toBeGreaterThan(0);
    expect(s.listNeeds({ open: true })).toHaveLength(0);
    // Stage times were recorded, with the wait on you marked.
    expect((s.stageEvents(w!.id) as { stage: string; waiting_on_you: number }[]).some((x) => x.stage === "needs_you" && x.waiting_on_you === 1)).toBe(true);
  });

  it("takes each item once, skips items claimed elsewhere, and closes rejected ones", async () => {
    const { e, s, settle, clock } = setup();
    st.tickets = [ticket("T1"), ticket("T2")];
    st.claimedElsewhere.add("T2");
    await settle();
    clock.now += 61_000;
    await settle();
    expect(s.listWork()).toHaveLength(1);
    const [n] = s.listNeeds({ open: true });
    e.reject(n!.id, "not ours");
    await settle();
    expect(s.listWork()[0]).toMatchObject({ stage: "done", outcome: "closed: rejected: not ours" });
    expect(st.issues).toHaveLength(0);
  });

  it("answers a question with a choice and routes on it", async () => {
    const { e, s, settle } = setup();
    st.tickets = [ticket("Q1", "a question")];
    await settle();
    const [n] = s.listNeeds({ open: true });
    expect(() => e.answer(n!.id, { choice: "nope" })).toThrow(/Choose one of/);
    e.answer(n!.id, { choice: "doc" });
    await settle();
    // The pipeline has no route for "doc": the item waits, with the reason shown.
    expect(s.listWork()[0]).toMatchObject({ stage: "waiting", type: "doc", reason: 'This pipeline has no route for "doc" for repo.' });
  });

  it("keeps a read grant from writing, and checks proposals against grants", async () => {
    const { e, s } = setup();
    const reader = { ...s.getConfig("worker", "builder")!, grants: [{ connector: "repo", access: "read" as const }] };
    await expect(e.gateway.call({ worker: reader }, "repo", "open_pr", {})).rejects.toBeInstanceOf(GrantError);
    await expect(e.gateway.call({ worker: reader }, "tickets", "read_ticket", {})).rejects.toThrow(/no grant/);
    expect((await e.gateway.handle({ worker: reader }, "repo").tools()).map((t) => t.name)).toEqual(["read_issue"]);
    await expect(e.gateway.checkProposal({ worker: reader }, "repo", "create_issue")).rejects.toThrow(/only read access/);
    // A dry run refuses writes even with a write grant.
    const writer = s.getConfig("worker", "builder")!;
    await expect(e.gateway.call({ worker: writer, dryRun: true }, "repo", "open_pr", {})).rejects.toThrow(/Dry run/);
    // Tool input is validated.
    await expect(e.gateway.call({ worker: writer }, "repo", "create_issue", { title: 1 })).rejects.toThrow();
  });

  it("fails the item when triage proposes a write it has no grant for", async () => {
    const { s, settle } = setup();
    s.putConfig("worker", { ...s.getConfig("worker", "triage")!, grants: [{ connector: "repo", access: "read" }] });
    s.putConfig("pipeline", { ...s.getConfig("pipeline", "p")!, retries: [] });
    st.tickets = [ticket("T1")];
    await settle();
    expect(s.listWork()[0]).toMatchObject({ stage: "failed" });
    expect(s.listWork()[0]!.reason).toMatch(/only read access/);
    expect(s.listNeeds()).toHaveLength(0);
  });

  it("starts nothing while automation is off, until start-now", async () => {
    const { e, s, settle } = setup({ workerAutomation: false });
    st.tickets = [ticket("T1")];
    await settle();
    const [w] = s.listWork();
    expect(w).toMatchObject({ stage: "intake" });
    expect(w!.reason).toMatch(/Automation is off for triage/);
    e.startNow(w!.id);
    await settle();
    expect(s.work(w!.id)!.stage).toBe("needs_you");

    // Pipeline automation off: no polling at all.
    const t = setup({ pipelineAutomation: false });
    st.tickets = [ticket("T9")];
    await t.settle();
    expect(t.s.listWork()).toHaveLength(0);
    await t.e.checkNow("p");
    expect(t.s.listWork()).toHaveLength(1);
    await t.settle();
    expect(t.s.listWork()[0]!.stage).toBe("intake");
  });

  it("keeps the global pause across a restart", async () => {
    const { e, s, settle, reopen } = setup();
    e.setPaused(true);
    const e2 = reopen();
    expect(e2.paused).toBe(true);
    st.tickets = [ticket("T1")];
    await settle();
    e2.tick();
    await e2.idle();
    expect(s.listWork()).toHaveLength(0);
  });

  it("retries with backoff, then fails, and retry resumes at the failed stage", async () => {
    const { e, s, settle, clock } = setup();
    st.aiKind = "code";
    st.tickets = [ticket("T1")];
    await settle();
    await e.approve(s.listNeeds({ open: true })[0]!.id);
    st.buildFailures = 3;
    await settle();
    let w = s.listWork()[0]!;
    expect(w).toMatchObject({ stage: "building", attempts: 1, not_before: clock.now + 60_000 });
    await settle();
    expect(s.work(w.id)!.attempts).toBe(1); // still waiting out the delay
    clock.now += 60_000;
    await settle();
    expect(s.work(w.id)).toMatchObject({ attempts: 2, not_before: clock.now + 600_000 });
    clock.now += 600_000;
    await settle();
    w = s.work(w.id)!;
    expect(w).toMatchObject({ stage: "failed", resume_stage: "building" });
    expect(w.reason).toMatch(/Failed after 3 tries: build broke/);
    // A failed item keeps its claim and workspace for a retry.
    expect(w.cleaned).toBe(0);
    expect(st.released).toEqual([]);
    expect(st.cleanups).toBe(0);

    e.retry(w.id);
    await settle();
    expect(s.work(w.id)!.stage).toBe("monitoring");
    for (let i = 0; i < 5 && s.work(w.id)!.stage !== "done"; i++) {
      clock.now += 60_000;
      await settle();
    }
    expect(s.work(w.id)).toMatchObject({ stage: "done", cleaned: 1 });
    expect(st.released).toEqual(["T1"]);
    expect(st.cleanups).toBe(1);
  });

  it("ignores a step's late result after the item was cancelled", async () => {
    const { e, s, settle } = setup();
    st.tickets = [ticket("T1")];
    await settle();
    await e.approve(s.listNeeds({ open: true })[0]!.id);
    let open!: () => void;
    st.gate = new Promise<void>((r) => (open = r));
    e.tick(); // triage → ready
    await e.idle();
    e.tick(); // route → building, step waits on the gate
    const w = s.listWork()[0]!;
    expect(e.isRunning(w.id)).toBe(true);
    e.cancel(w.id);
    st.gate = null;
    open();
    await e.idle();
    expect(s.work(w.id)!.stage).toBe("cancelled");
    expect(s.timeline(w.id).some((t: { text: string }) => /late result/.test(t.text))).toBe(true);
    expect(st.prs).toBe(1); // the step ran, but its outcome changed nothing
    // What it made after the cancel is undone too, once, after the step ended.
    await settle(1);
    expect(st.undone.filter((u) => u === "close_pr 1")).toHaveLength(1);
    expect(st.undone).toEqual(expect.arrayContaining(["builder's own undo", "close_issue #1"]));
  });

  it("caps builders and routes the rest to waiting", async () => {
    const { e, s, settle } = setup({ builderCap: 1 });
    st.tickets = [ticket("T1"), ticket("T2")];
    await settle();
    for (const n of s.listNeeds({ open: true })) await e.approve(n.id);
    let open!: () => void;
    st.gate = new Promise<void>((r) => (open = r));
    for (let i = 0; i < 4; i++) {
      e.tick();
      await new Promise((r) => setTimeout(r, 5));
    }
    const stages = s.listWork({ active: true }).map((w) => w.stage).sort();
    expect(stages).toEqual(["building", "waiting"]);
    expect(s.listWork({ stage: "waiting" })[0]!.reason).toMatch(/busy/);
    st.gate = null;
    open();
    await settle(12);
    expect(s.listWork().map((w) => w.stage)).toEqual(["monitoring", "monitoring"]);
  });

  it("recovers after a restart: re-runs leased steps, never repeats an interrupted write", async () => {
    const { e, s, settle, reopen } = setup();
    st.tickets = [ticket("T1"), ticket("T2")];
    await settle();
    const [n1, n2] = s.listNeeds({ open: true });
    // T1: the approved write was executing when Night Shift stopped.
    s.setAction(s.actions(n1!.id)[0]!.id, "executing");
    // T2: a step was running (lease held).
    const w2 = s.work(n2!.work_id)!;
    s.move(w2.id, "triaging");
    s.lease(w2.id, "old-token", "triaging", "triage");

    const e2 = reopen();
    e2.recover();
    const w1 = s.work(n1!.work_id)!;
    expect(w1.stage).toBe("failed");
    expect(w1.reason).toMatch(/interrupted by a restart/);
    expect(s.actions(n1!.id)[0]!.status).toBe("failed");
    expect(s.leaseOf(w2.id)).toBeUndefined();
    expect(st.issues).toHaveLength(0);
    e2.tick();
    await e2.idle();
    expect(s.work(w2.id)!.stage).toBe("needs_you"); // the step ran again
    void e;
  });

  it("dry-runs triage without saving or writing", async () => {
    const { e, s } = setup();
    const out = await e.tryTriage("p", ticket("D1"), "tickets");
    expect(out).toMatchObject({ kind: "needs_you" });
    expect(s.listWork()).toHaveLength(0);
    expect(st.issues).toHaveLength(0);
  });

  it("records persisted once() results so a re-run doesn't repeat a write", async () => {
    const { e, s, settle } = setup();
    st.tickets = [ticket("T1")];
    await settle();
    await e.approve(s.listNeeds({ open: true })[0]!.id);
    st.buildFailures = 0;
    await settle(3);
    const w = s.listWork()[0]!;
    expect(s.getState(w.id, "builder", "once:pr")).toEqual({ value: { pr: 1 } });
    // A rebuild (as after a restart) returns the saved value.
    s.move(w.id, "building");
    await settle(2);
    expect(st.prs).toBe(1);
  });
});

describe("folder modules", () => {
  it("loads only trusted folders, by content hash", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-mod-"));
    dirs.push(dir);
    const mdir = path.join(dir, "hello");
    fs.mkdirSync(mdir);
    fs.writeFileSync(
      path.join(mdir, "index.mjs"),
      `export default { kind: "worker", name: "hello", title: "Hello", role: "outlet", deliver: async () => ({ kind: "done" }) };`,
    );
    const trusted = new Set<string>();
    const r = new Registry();
    await r.loadFolder(dir, (n, h) => trusted.has(`${n}:${h}`), () => {});
    expect(r.folder[0]).toMatchObject({ name: "hello", trusted: false, loaded: false });
    expect(r.workers.has("hello")).toBe(false);

    trusted.add(`hello:${hashDir(mdir)}`);
    await r.loadFolder(dir, (n, h) => trusted.has(`${n}:${h}`), () => {});
    expect(r.folder[0]).toMatchObject({ trusted: true, loaded: true, provides: ["worker:hello"] });
    expect(r.workers.has("hello")).toBe(true);

    // Any change, in any file, needs a new approval.
    fs.writeFileSync(path.join(mdir, "extra.txt"), "x");
    const r2 = new Registry();
    await r2.loadFolder(dir, (n, h) => trusted.has(`${n}:${h}`), () => {});
    expect(r2.folder[0]).toMatchObject({ trusted: false, loaded: false });
  });

  it("a folder added while the app runs can be listed and trusted without a restart", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-mod-"));
    dirs.push(dir);
    const db = new DatabaseSync(path.join(dir, "t.db"));
    dbs.push(db);
    const reg = new Registry();
    const e = new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets() });
    const modulesDir = path.join(dir, "modules");
    const reloadModules = () => reg.loadFolder(modulesDir, (n, h) => e.store.trusted(n, h), () => {});
    await reloadModules(); // startup: nothing there yet
    const table = engineCommands({ engine: e, home: dir, modulesDir, reloadModules });

    const mdir = path.join(modulesDir, "late");
    fs.mkdirSync(mdir, { recursive: true });
    fs.writeFileSync(path.join(mdir, "index.mjs"), `export default { kind: "worker", name: "late", title: "Late", role: "outlet", deliver: async () => ({ kind: "done" }) };`);

    const listed = await dispatch(table, "module.list", {}, { origin: "cli" });
    expect(listed).toMatchObject({ ok: true, result: { folder: [{ name: "late", trusted: false }] } });
    const trusted = await dispatch(table, "module.trust", { name: "late" }, { origin: "cli" });
    expect(trusted).toMatchObject({ ok: true, result: { name: "late", loaded: true } });
    expect(reg.workers.has("late")).toBe(true);
  });
});

describe("owner answers", () => {
  it("resume the step even with automation off, and the stall shows a reason", async () => {
    st.tickets = [ticket("T1")];
    const { e, s, settle } = setupWith({ pipelineAutomation: false, workerAutomation: false });
    await e.checkNow("p");
    await settle();
    const [w] = s.listWork();
    expect(w!.reason).toMatch(/Automation is off for Tickets to fixes/);
    e.startNow(w!.id);
    await settle();
    const [n] = s.listNeeds({ open: true });
    e.reject(n!.id, "no");
    await settle();
    expect(s.work(w!.id)).toMatchObject({ stage: "done", outcome: "closed: rejected: no" });
  });
});

describe("advisor fixes", () => {
  it("doesn't bring back an item cancelled while its approved action runs", async () => {
    const { e, s, settle } = setup();
    st.tickets = [ticket("T1")];
    await settle();
    const [n] = s.listNeeds({ open: true });
    let release!: () => void;
    st.issueGate = new Promise((r) => (release = r));
    const approving = e.approve(n!.id);
    await new Promise((r) => setTimeout(r, 10));
    const id = s.listWork()[0]!.id;
    e.cancel(id);
    release();
    await approving;
    await settle();
    expect(s.work(id)).toMatchObject({ stage: "cancelled" });
    expect(st.issues).toHaveLength(1);
    expect(s.timeline(id).some((t) => /Done after the work moved on/.test(t.text))).toBe(true);
  });

  it("fails a proposal whose input doesn't fit the tool, before it's shown", async () => {
    const { s, settle } = setup();
    st.badInput = true;
    st.tickets = [ticket("T1")];
    await settle(3);
    expect(s.listNeeds({ open: true })).toHaveLength(0);
    expect(s.listWork()[0]!.reason).toMatch(/bad input/);
  });

  it("keeps the global pause when you answer", async () => {
    const { e, s, settle } = setup();
    st.tickets = [ticket("T1")];
    await settle();
    e.setPaused(true);
    e.reject(s.listNeeds({ open: true })[0]!.id, "no");
    await settle();
    const w = s.listWork()[0]!;
    expect(w.stage).toBe("triaging");
    e.setPaused(false);
    await settle();
    expect(s.work(w.id)).toMatchObject({ stage: "done", outcome: "closed: rejected: no" });
  });

  it("check-now doesn't wait for running steps", async () => {
    const { e, s, settle } = setup();
    st.tickets = [ticket("T1")];
    await settle();
    let release!: () => void;
    st.gate = new Promise((r) => (release = r));
    const done = e.approve(s.listNeeds({ open: true })[0]!.id);
    await done;
    for (let i = 0; i < 20 && s.listWork()[0]!.stage !== "building"; i++) {
      e.tick();
      await new Promise((x) => setTimeout(x, 5));
    }
    expect(s.listWork()[0]!.stage).toBe("building");
    st.tickets.push(ticket("T2"));
    const r = await Promise.race([e.checkNow("p").then(() => "polled"), new Promise((x) => setTimeout(() => x("hung"), 500))]);
    expect(r).toBe("polled");
    expect(s.listWork()).toHaveLength(2);
    release();
    await settle();
  });
});
