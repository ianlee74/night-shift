import { describe, expect, it } from "vitest";
import { Store } from "../src/core/store.js";
import { defineFunction } from "../src/sdk/index.js";
import { act, ask, engineWith, line, one } from "./engine-harness.js";

/** Rules of docs/STEP-STANDARD.md that the other engine tests don't run: 9, 10 and 12. */

const fn = (name: string, step: "action" | "monitor", run: (ctx: any) => Promise<any>) => defineFunction({ kind: "function", name, title: name, step, outputs: ["done"], run });

describe("rule 9: only declared outputs", () => {
  it("an action that comes back with another output is an error, and its write isn't sent again", async () => {
    let ran = 0;
    const t = engineWith({ retries: [1, 1], steps: [{ id: "f", name: "F", kind: "action", function: "odd", connector: "svc" }], edges: line("f") }, { functions: [fn("odd", "action", async () => ({ output: `odd${++ran}` }))] });
    await t.settle(2);
    t.clock.now += 5000;
    await t.settle(3);
    expect(ran).toBe(1);
    expect(t.needs().map((n) => n.question).join()).toMatch(/odd1/);
  });
});

describe("rule 10: everything is logged", () => {
  it("a run keeps what went in and out and how it failed, with secrets left out of all of it", async () => {
    const key = "s3cr3t-value-long-enough-1234";
    try {
      const t = engineWith({ steps: [act("a", { input: { id: "a", text: `with ${key}` } }), act("b")], edges: line("a", "b") });
      // Reading it is enough: from then on it's known.
      await t.e.secrets.set("connector:svc:key", key);
      Store.secretValues.clear();
      await t.e.secrets.get("connector:svc:key");
      t.does.a = () => ({ said: `back ${key}` });
      t.does.b = () => {
        throw new Error(`refused ${key}`);
      };
      await t.settle();
      const db = t.e.store.db;
      const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((x) => x.name).filter((x) => x !== "config" && x !== "graph_versions");
      const holding = tables.filter((n) => JSON.stringify(db.prepare(`SELECT * FROM "${n}"`).all()).includes(key));
      const runs = JSON.stringify(db.prepare("SELECT * FROM step_runs").all());
      expect(runs).toMatch(/with /);
      expect(runs).toMatch(/back /);
      expect(runs).toMatch(/refused /);
      expect(holding).toEqual([]);
      const need = t.e.store.addNeeds(1, "building" as never, "x", `Use ${key}?`, undefined, [{ connector: "svc", tool: "write", input: { text: key }, summary: `Send ${key}` }]);
      const kept = db.prepare("SELECT n.question, a.summary, a.input FROM needs n JOIN actions a ON a.needs_id = n.id WHERE n.id = ?").get(need) as { question: string; summary: string; input: string };
      expect(kept.question + kept.summary).not.toContain(key);
      // What an approval sends is sent as it is.
      expect(kept.input).toContain(key);
    } finally {
      Store.secretValues.delete(key);
    }
  });
});

describe("rule 12: the least it needs", () => {
  it("only an action gets to write", async () => {
    let refused = "";
    const look = fn("look", "monitor", async (ctx) => {
      await ctx.connectors.get("svc").call("write", { id: "x" }).catch((e: Error) => void (refused = e.message));
      return { output: "done" };
    });
    const t = engineWith({ steps: [{ id: "m", name: "M", kind: "monitor", function: "look", connector: "svc", grants: [{ connector: "svc", access: "read" }] }], edges: line("m") }, { functions: [look] });
    await t.settle();
    expect(refused).not.toBe("");
    expect(t.calls).toEqual([]);
  });

  it("a test item stops before every action", async () => {
    const t = engineWith({ steps: [act("a"), act("b"), ask()], edges: line("a", "b", "ask") }, { items: [] });
    const id = t.e.testItem("p", undefined, one());
    await t.settle();
    expect(t.calls).toEqual([]);
    t.e.release({ branch: t.e.runs.branches(id)[0]!.id });
    await t.settle();
    expect(t.calls).toEqual(["a"]);
  });
});
