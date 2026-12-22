import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import github from "../src/connectors/github.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { checkPipeline, normalize, type CheckContext } from "../src/core/validate.js";
import { setGitHubFactoryForTests } from "../src/github/client.js";
import { FakeGitHub } from "./github/fakes.js";

/**
 * A pipeline's When cancelled path, as the SDLC samples use it: the issue is locked with a label
 * while it runs; cancelling it runs the path after the undo, which takes the lock off. Then the
 * cancel's choice decides whether the trigger takes the issue in again (retry) or never does.
 */

const R = "o/app";
let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  setGitHubFactoryForTests(null);
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

const pipeline = {
  id: "p",
  name: "P",
  running: true,
  retries: [],
  triggers: [{ id: "in", kind: "connector", connector: "gh", query: { search: `repo:${R} label:go -label:running` }, intervalSec: 60 }],
  steps: [
    { id: "lock", name: "Lock", kind: "action", connector: "gh", tool: "add_labels", input: { ref: "{{ref}}", labels: ["running"] } },
    { id: "hold", name: "Hold", kind: "ask", question: "ok?", outputs: ["yes"] },
    { id: "unlock", name: "Remove running", kind: "action", connector: "gh", tool: "remove_label", input: { ref: "{{ref}}", label: "running" } },
    { id: "tag", name: "Add cancelled", kind: "action", connector: "gh", tool: "add_labels", input: { ref: "{{ref}}", labels: ["was-cancelled"] } },
  ],
  edges: [
    { from: "in", to: "lock" },
    { from: "lock", output: "done", to: "hold" },
    { from: "oc", to: "unlock" },
    { from: "unlock", output: "done", to: "tag" },
  ],
  subpipelines: [{ id: "oc", name: "When cancelled", when: "cancelled" }],
};

async function running() {
  const f = new FakeGitHub("owner");
  setGitHubFactoryForTests(() => f.asGitHub());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-when-cancelled-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: new Date(2026, 5, 1, 9, 0, 0).getTime() };
  f.clock = () => new Date(clock.now);
  const reg = new Registry();
  reg.register(github);
  const e = new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => clock.now });
  e.store.putConfig("connector", { id: "gh", name: "GitHub", type: "github", config: { token: "gh" }, enabled: true });
  e.store.putConfig("pipeline", pipeline as never);
  f.addIssue(R, 1, { labels: ["go"], author: "owner", association: "OWNER" });
  const ticks = async (n: number) => {
    for (let i = 0; i < n; i++) {
      clock.now += 61_000;
      e.tick();
      await e.idle();
    }
  };
  await ticks(3);
  const w = e.store.listWork({ limit: 10 })[0]!;
  return { f, e, w, ticks, labels: () => f.issues.get(`${R}#1`)!.labels, items: () => e.store.listWork({ limit: 10 }) };
}

describe("When cancelled", () => {
  it("runs its actions after the undo, in order, and keeps what they made", async () => {
    const t = await running();
    expect(t.e.store.work(t.w.id)!.stage).toBe("needs_you");
    expect(t.labels()).toContain("running");
    expect(t.e.undoPlan(t.w.id).whenCancelled).toEqual({ name: "When cancelled", steps: [{ id: "unlock", name: "Remove running" }, { id: "tag", name: "Add cancelled" }] });
    t.e.cancel(t.w.id);
    await t.e.idle();
    expect(t.e.store.work(t.w.id)!.stage).toBe("cancelled");
    expect(t.labels()).not.toContain("running");
    expect(t.labels()).toContain("was-cancelled");
    const text = t.e.store.timeline(t.w.id).map((x: { text: string }) => x.text);
    expect(text).toContain("When cancelled: Remove running → done");
    expect(text).toContain("When cancelled: Add cancelled → done");
  });

  it("with retry, the trigger takes the issue in again at its next check", async () => {
    const t = await running();
    t.e.cancel(t.w.id, { retry: true });
    await t.e.idle();
    await t.ticks(2);
    const again = t.items().filter((x) => x.id !== t.w.id);
    expect(again).toHaveLength(1);
    expect(again[0]!.origin_ref).toBe(t.w.origin_ref);
  });

  it("with never, the trigger leaves it alone, even after it leaves the search and comes back", async () => {
    const t = await running();
    t.e.cancel(t.w.id, { never: true });
    await t.e.idle();
    await t.ticks(2);
    const issue = t.f.issues.get(`${R}#1`)!;
    issue.labels = issue.labels.filter((l) => l !== "go");
    await t.ticks(4);
    issue.labels = [...issue.labels, "go"];
    await t.ticks(3);
    expect(t.items()).toHaveLength(1);
  });

  it("refuses two choices at once", async () => {
    const t = await running();
    expect(() => t.e.cancel(t.w.id, { retry: true, never: true })).toThrow(/one of/);
  });
});

describe("checking a When cancelled path", () => {
  const ctx: CheckContext = { connectors: new Map([["gh", { type: "github", replyable: true, trigger: true, codeHost: true }]]), functions: new Map() };
  const errors = (p: unknown) => checkPipeline(normalize(PipelineConfig.parse(p)), ctx).filter((x) => x.level === "error").map((x) => x.message);

  it("accepts the pipeline above", () => {
    expect(errors(pipeline)).toEqual([]);
  });

  it("refuses a step on it that isn't an action, and a line into it", () => {
    const p = structuredClone(pipeline);
    p.edges.push({ from: "tag", output: "done", to: "hold" }, { from: "hold", output: "yes", to: "oc" });
    expect(errors(p)).toEqual(expect.arrayContaining([expect.stringContaining('"Hold" can\'t be on the When cancelled path'), expect.stringContaining("Nothing can lead into")]));
  });

  it("refuses a second one", () => {
    const p = structuredClone(pipeline) as typeof pipeline;
    p.subpipelines.push({ id: "oc2", name: "Also", when: "cancelled" });
    expect(errors(p)).toEqual(expect.arrayContaining([expect.stringContaining("Only one sub-pipeline")]));
  });
});
