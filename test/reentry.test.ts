import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import type { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { defineConnector, type IntakeItem } from "../src/sdk/index.js";

/**
 * Re-entry: an item a trigger took that leaves its search (two complete checks in a row) and comes
 * back runs again as a new item. A fake search connector that returns every match on each check.
 */

let st: { found: IntakeItem[]; complete: boolean; fail: boolean };
beforeEach(() => {
  st = { found: [], complete: true, fail: false };
});

const search = defineConnector({
  kind: "connector",
  type: "fake-search",
  title: "Fake search",
  wholeResults: true,
  intakeQuery: (z) => z.object({ search: z.string().optional() }),
  create: () => ({
    tools: () => [],
    call: async () => ({}),
    intake: {
      poll: async () => {
        if (st.fail) throw new Error("search is down");
        return { items: st.found, cursor: null, complete: st.complete };
      },
    },
  }),
});

/** The same, but a stream of new things: it can't tell that an item left. */
const stream = defineConnector({
  kind: "connector",
  type: "fake-stream",
  title: "Fake stream",
  intakeQuery: (z) => z.object({}),
  create: () => ({ tools: () => [], call: async () => ({}), intake: { poll: async () => ({ items: st.found, cursor: null, complete: true }) } }),
});

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

const HOLD = { steps: [{ id: "hold", name: "Hold", kind: "ask", question: "?", outputs: ["ok"] }] as never, edges: [{ from: "in", to: "hold" }] };
const DONE = { steps: [] as never, edges: [] };

function setup(pipeline: Partial<PipelineConfig> & Pick<PipelineConfig, "steps" | "edges">) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-reentry-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: new Date(2026, 5, 1, 9, 0, 0).getTime() };
  const reg = new Registry();
  for (const m of [search, stream]) reg.register(m);
  const e = new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => clock.now });
  const s = e.store;
  s.putConfig("connector", { id: "gh", name: "GitHub", type: "fake-search", config: {}, enabled: true });
  s.putConfig("connector", { id: "feed", name: "Feed", type: "fake-stream", config: {}, enabled: true });
  s.putConfig("pipeline", { id: "p", name: "Test", running: true, retries: [], triggers: [{ id: "in", kind: "connector", connector: "gh", query: { search: "label:triage" }, intervalSec: 60 }], ...pipeline } as never);
  /** One check of every trigger, a minute after the last. */
  const check = async () => {
    clock.now += 61_000;
    for (let i = 0; i < 4; i++) {
      e.tick();
      await e.idle();
    }
  };
  const items = () => s.listWork({ limit: 50 }).sort((a, b) => a.id - b.id);
  return { e, s, check, items };
}

const issue = (n: number, title = `Issue ${n}`): IntakeItem => ({ ref: `o/r#${n}`, title, body: `Body of ${n}`, data: { number: n } });

describe("re-entry", () => {
  it("an item that leaves the search for two checks and comes back runs again, built from the source as it is now", async () => {
    const t = setup(DONE);
    st.found = [issue(1)];
    await t.check();
    expect(t.items().map((w) => w.stage)).toEqual(["done"]);
    st.found = [];
    await t.check();
    await t.check();
    st.found = [issue(1, "Issue 1, edited")];
    await t.check();
    const [a, b] = t.items();
    expect(t.items()).toHaveLength(2);
    expect(b!.title).toBe("Issue 1, edited");
    expect(t.s.timeline(a!.id).some((x) => x.text.includes(`run again as #${b!.id}`))).toBe(true);
    expect(t.s.timeline(b!.id).some((x) => x.text.includes(`Run again from #${a!.id}`))).toBe(true);
    expect(t.s.seen("p", "gh", "o/r#1")).toMatchObject({ work_id: b!.id, left_at: null, trigger: "in" });
    // Staying in the search doesn't start it again.
    await t.check();
    expect(t.items()).toHaveLength(2);
  });

  it("an item missing from only one check hasn't left (search index lag)", async () => {
    const t = setup(DONE);
    st.found = [issue(1)];
    await t.check();
    st.found = [];
    await t.check();
    st.found = [issue(1)];
    await t.check();
    st.found = [];
    await t.check();
    st.found = [issue(1)];
    await t.check();
    expect(t.items()).toHaveLength(1);
  });

  it("a check that may have been cut off (the 300 cap) or failed marks nothing as left", async () => {
    const t = setup(DONE);
    st.found = [issue(1)];
    await t.check();
    st.found = [];
    st.complete = false;
    await t.check();
    await t.check();
    st.fail = true;
    await t.check();
    await t.check();
    st.fail = false;
    st.complete = true;
    st.found = [issue(1)];
    await t.check();
    expect(t.items()).toHaveLength(1);
  });

  it("an item that leaves and comes back while its item is still open doesn't start a second one, nor later when that one ends", async () => {
    const t = setup(HOLD);
    st.found = [issue(1)];
    await t.check();
    // The run takes its own label off (it leaves the search) and puts it back before it ends.
    st.found = [];
    await t.check();
    await t.check();
    await t.check();
    expect(t.s.seen("p", "gh", "o/r#1")!.left_at).toBeNull();
    st.found = [issue(1)];
    await t.check();
    expect(t.items()).toHaveLength(1);
    t.e.answer(t.s.listNeeds({ open: true })[0]!.id, { choice: "ok" });
    await t.check();
    await t.check();
    expect(t.items().map((x) => x.stage)).toEqual(["done"]);
    // Once it has ended, leaving and coming back does run it again.
    st.found = [];
    await t.check();
    await t.check();
    st.found = [issue(1)];
    await t.check();
    expect(t.items()).toHaveLength(2);
  });

  it("whenBack: ignore never runs it again", async () => {
    const t = setup({ ...DONE, triggers: [{ id: "in", kind: "connector", connector: "gh", query: { search: "label:triage" }, intervalSec: 60, whenBack: "ignore" }] as never });
    st.found = [issue(1)];
    await t.check();
    st.found = [];
    await t.check();
    await t.check();
    st.found = [issue(1)];
    await t.check();
    expect(t.items()).toHaveLength(1);
  });

  it("a changed search forgets what had left under the old one", async () => {
    const t = setup(DONE);
    st.found = [issue(1)];
    await t.check();
    st.found = [];
    await t.check();
    await t.check();
    expect(t.s.seen("p", "gh", "o/r#1")!.left_at).not.toBeNull();
    const p = t.s.getConfig("pipeline", "p")!;
    t.s.putConfig("pipeline", { ...p, triggers: [{ ...p.triggers[0]!, query: { search: "label:other" } }] });
    st.found = [issue(1)];
    await t.check();
    expect(t.items()).toHaveLength(1);
    expect(t.s.seen("p", "gh", "o/r#1")!.left_at).toBeNull();
  });

  it("with two triggers on one connection, one's checks don't mark the other's items as left", async () => {
    const t = setup({
      ...DONE,
      triggers: [
        { id: "in", kind: "connector", connector: "gh", query: { search: "label:a" }, intervalSec: 60 },
        { id: "in2", kind: "connector", connector: "gh", query: { search: "label:b" }, intervalSec: 60 },
      ] as never,
    });
    // Both triggers see the same fake results; the item is taken by whichever checks first.
    st.found = [issue(1)];
    await t.check();
    const by = t.s.seen("p", "gh", "o/r#1")!.trigger;
    expect(["in", "in2"]).toContain(by);
    const other = by === "in" ? "in2" : "in";
    // Only the trigger that took it counts it as missing.
    expect(t.s.noteMissing("p", "gh", other, new Set())).toEqual([]);
    expect(t.s.noteMissing("p", "gh", other, new Set())).toEqual([]);
    expect(t.s.seen("p", "gh", "o/r#1")!.left_at).toBeNull();
  });

  it("a connection that can't return every match never marks items as left", async () => {
    const t = setup({ ...DONE, triggers: [{ id: "in", kind: "connector", connector: "feed", intervalSec: 60 }] as never });
    st.found = [issue(1)];
    await t.check();
    st.found = [];
    await t.check();
    await t.check();
    await t.check();
    st.found = [issue(1)];
    await t.check();
    expect(t.items()).toHaveLength(1);
    expect(t.s.seen("p", "feed", "o/r#1")!.left_at).toBeNull();
  });
});
