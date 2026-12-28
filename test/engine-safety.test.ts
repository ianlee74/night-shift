import { describe, expect, it } from "vitest";
import { testRule } from "../src/core/rules.js";
import { Store } from "../src/core/store.js";
import { defineFunction } from "../src/sdk/index.js";
import { act, ask, engineWith, line, one } from "./engine-harness.js";

/** What must hold however an item is stopped, moved on, cancelled or cut off half way. */

const gone = (code = "ENOTFOUND") => Object.assign(new Error(`getaddrinfo ${code}`), { code });
const undoable = (id: string) => () => ({ ref: `made-${id}`, undo: { tool: "undo_write", input: { id }, summary: `undo ${id}` } });
const CLEANUP = { edges: [...line("a", "ask"), { from: "cx", to: "cleanup" }], subpipelines: [{ id: "cx", name: "When cancelled", when: "cancelled" }] };
const stranger = { author: "rando", authorTrusted: false, self: false, public: true, association: "NONE", requiredLabels: 0, labels: [], editedAt: null, editedBy: null, actsAsOwner: true, textHash: "x" };

describe("a cancel", () => {
  it("carries on after a restart: the undo, the When cancelled steps, and picking it up again", async () => {
    const t = engineWith({ steps: [act("a"), ask(), act("cleanup")], ...CLEANUP });
    t.does.a = undoable("a");
    await t.settle();
    const id = t.item().id;
    let hang = true;
    t.does["undo:a"] = () => (hang ? new Promise(() => {}) : { ok: true });
    t.e.cancel(id, { retry: true });
    await t.spin();
    expect(t.calls).toEqual(["a", "undo:a"]);
    await t.e.shutdown(10);
    hang = false;
    const e2 = t.make();
    e2.recover();
    await t.settle(3, e2);
    expect(t.calls.slice(0, 4)).toEqual(["a", "undo:a", "undo:a", "cleanup"]);
    expect(e2.undoPlan(id).undo).toEqual([]);
    t.clock.now += 61_000;
    await t.settle(3, e2);
    expect(t.items()).toHaveLength(2);
    // Finished: another restart does nothing more.
    const n = t.calls.length;
    const e3 = t.make();
    e3.recover();
    await t.settle(2, e3);
    expect(t.calls).toHaveLength(n);
  });

  it("never runs a When cancelled step twice when a restart cut it off", async () => {
    const t = engineWith({ steps: [act("a"), ask(), act("cleanup")], ...CLEANUP });
    await t.settle();
    const id = t.item().id;
    t.does.cleanup = () => new Promise(() => {});
    t.e.cancel(id);
    await t.spin();
    await t.e.shutdown(10);
    const e2 = t.make();
    e2.recover();
    await t.settle(3, e2);
    expect(t.calls.filter((c) => c === "cleanup")).toHaveLength(1);
    expect(t.text(id, e2)).toMatch(/CLEANUP was interrupted by a restart, so it may or may not have happened/);
  });

  it("of a test item doesn't run the When cancelled steps", async () => {
    const t = engineWith({ steps: [act("a"), ask(), act("cleanup")], ...CLEANUP }, { items: [] });
    const id = t.e.testItem("p", undefined, { title: "t" });
    await t.settle(3);
    t.e.cancel(id);
    await t.settle(3);
    expect(t.calls).toEqual([]);
    expect(t.text(id)).toMatch(/not run, because this is a test item/);
  });

  it("undoes once, even when Undo again is asked for meanwhile", async () => {
    const t = engineWith({ steps: [act("a"), ask()], edges: line("a", "ask") });
    t.does.a = undoable("a");
    await t.settle();
    const id = t.item().id;
    t.does["undo:a"] = () => new Promise((r) => setTimeout(r, 30));
    t.e.cancel(id);
    await new Promise((r) => setTimeout(r, 5));
    await expect(t.e.undoAgain(id)).rejects.toThrow(/still being undone/);
    await t.settle(2);
    expect(t.calls).toEqual(["a", "undo:a"]);
  });

  it("undoes a write you approved", async () => {
    const fn = defineFunction({
      kind: "function", name: "prop", title: "P", step: "action", outputs: ["done"],
      run: async (ctx) => (ctx.answers.length ? { output: "done" } : { kind: "needs_you", question: "OK?", actions: [{ connector: "svc", tool: "write", input: { id: "w" }, summary: "Write w" }] }),
    });
    const t = engineWith({ steps: [{ id: "f", name: "F", kind: "action", function: "prop", connector: "svc" }, ask()], edges: line("f", "ask") }, { functions: [fn] });
    t.does.w = undoable("w");
    await t.settle(3);
    const id = t.item().id;
    await t.e.approve(t.needs(id)[0]!.id);
    await t.settle(3);
    expect(t.e.undoPlan(id).undo).toMatchObject([{ summary: "undo w" }]);
    t.e.cancel(id);
    await t.settle(3);
    expect(t.calls).toEqual(["w", "undo:w"]);
  });
});

describe("a module function in a loop", () => {
  it("writes once per item, or once each time round when it says so", async () => {
    const writes: string[] = [];
    let fails = 1;
    const fn = defineFunction({
      kind: "function", name: "w", title: "W", step: "action", outputs: ["done"],
      run: async (ctx) => {
        await ctx.once("a", async () => void writes.push("item"));
        await ctx.once("b", async () => void writes.push("visit"), { per: "visit" });
        if (fails-- > 0) throw new Error("later");
        return { output: "done" };
      },
    });
    const t = engineWith({ retries: [1], steps: [{ id: "f", name: "F", kind: "action", function: "w", connector: "svc" }, { ...ask(), outputs: ["again", "stop"] }], edges: [...line("f", "ask"), { from: "ask", output: "again", to: "f" }] }, { functions: [fn] });
    await t.settle(2);
    t.clock.now += 2000;
    await t.settle(3);
    expect(writes).toEqual(["item", "visit"]);
    t.e.answer(t.needs()[0]!.id, { choice: "again" });
    await t.settle(3);
    expect(writes).toEqual(["item", "visit", "visit"]);
  });
});

describe("moving an item on", () => {
  it("a held item goes on only by Take it", async () => {
    const t = engineWith({ triggers: [{ id: "in", kind: "connector", connector: "svc", intervalSec: 60, untrusted: "ask" }], steps: [act("a")], edges: line("a") }, { items: [one("1", { trust: stranger })] });
    await t.settle(2);
    const id = t.item().id;
    const n = t.needs(id)[0]!;
    expect(n.worker).toMatch(/^trust:/);
    expect(() => t.e.reject(n.id)).toThrow(/Only an approval/);
    expect(() => t.e.retryFrom(id, { step: "a" })).toThrow(/Take it/);
    await t.settle(2);
    expect(t.calls).toEqual([]);
    t.e.answer(n.id, { choice: "Take it" });
    await t.settle(2);
    expect(t.calls).toEqual(["a"]);
  });

  it("Retry from waits for a write that's under way", async () => {
    const t = engineWith({ steps: [act("a")], edges: line("a") });
    const go: ((v: unknown) => void)[] = [];
    t.does.a = () => new Promise((r) => go.push(r));
    await t.spin();
    expect(() => t.e.retryFrom(t.item().id, { step: "a" })).toThrow(/is running a step/);
    go.forEach((r) => r({ ok: true }));
    await t.settle(2);
    expect(t.calls).toEqual(["a"]);
  });

  it("a failed item that was run again isn't retried as well", async () => {
    const t = engineWith({ steps: [act("a")], edges: line("a") });
    t.does.a = () => {
      throw Object.assign(new Error("no"), { retry: false });
    };
    await t.settle(3);
    const id = t.item().id;
    t.e.answer(t.needs(id)[0]!.id, { choice: "Stop branch" });
    await t.settle(2);
    delete t.does.a;
    const again = t.e.runAgain(id);
    expect(() => t.e.retry(id)).toThrow(new RegExp(`run again as #${again}`));
    await t.settle(3);
    expect(t.calls).toEqual(["a", "a"]);
  });

  it("Retry from onto a version without a Join leaves nothing waiting at it", async () => {
    const steps = [act("s"), act("a"), ask(), { id: "j", name: "J", kind: "join" }, act("end")];
    const start = [{ from: "in", to: "s" }, { from: "s", output: "done", to: "a" }, { from: "s", output: "done", to: "ask" }];
    const t = engineWith({ steps, edges: [...start, { from: "a", output: "done", to: "j" }, { from: "ask", output: "yes", to: "j" }, { from: "j", output: "done", to: "end" }] });
    await t.settle();
    const id = t.item().id;
    t.put({ steps: steps.filter((s) => s.id !== "j"), edges: [...start, { from: "a", output: "done", to: "end" }, { from: "ask", output: "yes", to: "end" }] });
    t.e.retryFrom(id, { step: "ask" });
    await t.settle();
    t.e.answer(t.needs(id)[0]!.id, { choice: "yes" });
    await t.settle();
    expect(t.item().stage).toBe("done");
  });

  it("two Joins that lead to each other don't wait for ever", async () => {
    const join = (id: string) => ({ id, name: id, kind: "join" });
    const e = (from: string, to: string) => ({ from, output: "done", to });
    const p = { steps: [act("s"), act("a"), act("b"), join("j1"), join("j2"), act("x"), act("y")], edges: [{ from: "in", to: "s" }, e("s", "a"), e("s", "b"), e("a", "j1"), e("b", "j2"), e("j1", "x"), e("j2", "y"), e("x", "j2"), e("y", "j1"), { from: "j1", output: "incomplete", to: "x" }, { from: "j2", output: "incomplete", to: "y" }] };
    const t = engineWith(p);
    await t.settle(6);
    expect(t.calls).toEqual(["s", "a", "b"]);
    const n = t.needs()[0]!;
    expect(n.question).toMatch(/waits for a line that can only arrive after it/);
    t.e.answer(n.id, { choice: "done" });
    await t.settle(1);
    expect(t.calls).toContain("x");
    expect(t.e.check(t.e.store.getConfig("pipeline", "p")!).some((x) => /Joins that lead to each other/.test(x.message))).toBe(true);
  });
});

describe("a trigger", () => {
  const DAILY = { id: "in", kind: "schedule", name: "Daily", connector: "svc", tool: "look", input: { id: "read" }, items: "items", at: ["09:30"], key: "{{id}}" };

  it("runs a schedule late when its service can't be reached at its time", async () => {
    const t = engineWith({ triggers: [DAILY], steps: [act("a")], edges: line("a") });
    await t.settle(2);
    t.does.read = () => {
      throw gone();
    };
    t.clock.now += 31 * 60_000;
    await t.settle(3);
    expect(t.calls).toEqual(["read"]);
    t.does.read = () => ({ items: [{ id: "k1", title: "K" }] });
    t.clock.now += 61_000;
    await t.settle(3);
    expect(t.calls).toEqual(["read", "read", "a"]);
    // Once: its slot is used now.
    t.clock.now += 60 * 60_000;
    await t.settle(3);
    expect(t.calls).toHaveLength(3);
  });

  it("leaves out rows with nothing for the key, and says so", async () => {
    const t = engineWith({ triggers: [{ ...DAILY, at: [], everySec: 60, key: "{{missing}}" }], steps: [act("a")], edges: line("a") });
    t.does.read = () => ({ items: [{ title: "K" }] });
    for (let i = 0; i < 3; i++) (t.clock.now += 61_000, await t.settle(2));
    expect(t.items()).toEqual([]);
    expect(t.e.attention.get("trigger:p:in")?.text).toMatch(/1 of 1 rows have nothing for the key/);
  });

  it("a check that was under way when the pipeline was edited runs the new steps", async () => {
    const t = engineWith({ steps: [act("a")], edges: line("a") });
    let go = () => {};
    t.src.poll = () => new Promise<void>((r) => (go = r));
    await t.spin(2);
    t.put({ steps: [act("b")], edges: line("b") });
    go();
    t.src.poll = undefined;
    await t.settle();
    expect(t.calls).toEqual(["b"]);
  });

  it("a check that was under way when the pipeline was stopped takes nothing in", async () => {
    const t = engineWith({ steps: [act("a")], edges: line("a") });
    let go = () => {};
    t.src.poll = () => new Promise<void>((r) => (go = r));
    await t.spin(2);
    t.put({ running: false });
    go();
    t.src.poll = undefined;
    await t.settle();
    expect(t.items()).toEqual([]);
    t.put();
    await t.settle();
    expect(t.calls).toEqual(["a"]);
  });

  it("takes its warning with it when it, or its pipeline, is removed, and leaves the other triggers' warnings", async () => {
    const IN = { id: "in", kind: "connector", connector: "svc", intervalSec: 60 };
    const t = engineWith({ triggers: [IN, { ...IN, id: "in-2" }], steps: [act("a")], edges: line("a") });
    t.src.poll = () => Promise.reject(new Error("no access"));
    await t.settle(1);
    expect([...t.e.attention.keys()].sort()).toEqual(["trigger:p:in", "trigger:p:in-2"]);
    t.put({ triggers: [IN] });
    expect([...t.e.attention.keys()]).toEqual(["trigger:p:in"]);
    t.e.store.deleteConfig("pipeline", "p");
    expect([...t.e.attention.keys()]).toEqual([]);
  });

  it("takes in what it could read, and says what it couldn't until a check that reads it all", async () => {
    const t = engineWith({ steps: [act("a")], edges: line("a") });
    t.src.problem = "#bots can't be read.";
    await t.settle();
    expect(t.calls).toEqual(["a"]);
    expect(t.e.attention.get("trigger:p:in")?.text).toBe("P: in: #bots can't be read.");
    t.src.problem = undefined;
    t.clock.now += 61_000;
    await t.settle(1);
    expect(t.e.attention.has("trigger:p:in")).toBe(false);
  });

  it("leaves no warning when it is removed while a check that fails is under way", async () => {
    const t = engineWith({ steps: [act("a")], edges: line("a") });
    let fail = () => {};
    t.src.poll = () => new Promise<void>((_, no) => (fail = () => no(new Error("no access"))));
    await t.spin(2);
    t.put({ triggers: [] });
    fail();
    await t.settle(1);
    expect([...t.e.attention.keys()]).toEqual([]);
  });

  it("goes on after the PC's clock is set back", async () => {
    const t = engineWith({ steps: [act("a")], edges: line("a") }, { items: [] });
    await t.settle(1);
    t.clock.now -= 5 * 3_600_000;
    t.src.items = [one()];
    await t.settle(1);
    t.clock.now += 61_000;
    await t.settle();
    expect(t.calls).toEqual(["a"]);
  });

  it("a source whose name starts with test- isn't a test item", async () => {
    const t = engineWith({ steps: [act("a")], edges: line("a") }, { items: [one("test-plan.md")] });
    await t.settle();
    expect(t.calls).toEqual(["a"]);
  });
});

describe("limits", () => {
  it("a pattern that would take for ever on a text is stopped", () => {
    const env = (title: string) => ({ get: () => title, visits: () => 0, now: () => 0 });
    const t = Date.now();
    expect(() => testRule(`title matches "^(\\\\w+\\\\s?)*$"`, env(`${"a".repeat(60)}!`))).toThrow(/took too long/);
    expect(Date.now() - t).toBeLessThan(2000);
    expect(testRule(`title matches "^fix"`, env("Fix it"))).toBe(true);
    expect(() => testRule(`title matches "("`, env("x"))).toThrow(/isn't a valid pattern/);
  });

  it("an older app refuses a newer database and leaves it alone", () => {
    const t = engineWith({ steps: [act("a")], edges: line("a") });
    t.db.exec("UPDATE meta SET value = '999' WHERE key = 'schema'");
    expect(() => new Store(t.db, () => 0)).toThrow(/older than its data/);
    expect(t.db.prepare("SELECT value FROM meta WHERE key = 'schema'").get()).toEqual({ value: "999" });
  });

  it("the lookups made after every step use an index", () => {
    const t = engineWith({ steps: [act("a")], edges: line("a") });
    for (const q of ["SELECT SUM(cost_usd) FROM ai_calls WHERE step_run = 1", "SELECT * FROM tool_calls WHERE step_run = 1", "DELETE FROM ai_logs WHERE at < 1", "SELECT * FROM needs WHERE status = 'open'", "SELECT 1 FROM work WHERE origin_connector = 'a' AND origin_ref = 'b'"])
      expect((t.db.prepare(`EXPLAIN QUERY PLAN ${q}`).all() as { detail: string }[])[0]!.detail, q).toMatch(/^SEARCH/);
  });

  it("the check warns about a loop that pays for AI and that nothing ends", () => {
    const write = { id: "w", name: "Write", kind: "build", mode: "text", prompt: "x" };
    const judge = (rules: object[]) => ({ id: "j", name: "Good?", kind: "decision", method: "rule", outputs: ["again", "ok"], rules, else: "ok" });
    const edges = [{ from: "in", to: "w" }, { from: "w", output: "done", to: "j" }, { from: "j", output: "again", to: "w" }];
    const warns = (rules: object[]) => engineWith({ steps: [write, judge(rules)], edges }).e;
    const said = (rules: object[]) => {
      const e = warns(rules);
      return e.check(e.store.getConfig("pipeline", "p")!).some((x) => /loop that nothing limits/.test(x.message));
    };
    expect(said([{ if: "title == 'x'", then: "again" }])).toBe(true);
    expect(said([{ if: "visits('w') < 3", then: "again" }])).toBe(false);
  });

  it("a pipeline that moves to another project leaves what it spent behind", () => {
    const t = engineWith({ project: "one", steps: [act("a")], edges: line("a") });
    for (const id of ["one", "two"]) t.e.store.putConfig("project", { id, name: id });
    const spend = (usd: number) => t.e.store.recordAi({ kind: "ask", provider: "ai", pipeline: "p", durationMs: 1, ok: true, usage: { costUsd: usd, costSource: "vendor" } });
    spend(1);
    t.put({ project: "two" });
    spend(0.25);
    expect([t.e.store.spend({ from: 0, project: "one" }).usd, t.e.store.spend({ from: 0, project: "two" }).usd]).toEqual([1, 0.25]);
  });
});
