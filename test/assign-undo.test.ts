import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import github from "../src/connectors/github.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { setGitHubFactoryForTests } from "../src/github/client.js";
import { FakeGitHub } from "./github/fakes.js";

/**
 * An `assign` Action, as SDLC 2 uses it: cancelling the item takes off the person it assigned, and
 * leaves anyone who was assigned before. The real GitHub connector over an in-memory GitHub.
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

async function assigned(before: string[]) {
  const f = new FakeGitHub("owner");
  setGitHubFactoryForTests(() => f.asGitHub());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-assign-undo-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: new Date(2026, 5, 1, 9, 0, 0).getTime() };
  f.clock = () => new Date(clock.now);
  const reg = new Registry();
  reg.register(github);
  const e = new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => clock.now });
  const s = e.store;
  s.putConfig("connector", { id: "gh", name: "GitHub", type: "github", config: { token: "gh" }, enabled: true });
  s.putConfig("pipeline", {
    id: "p",
    name: "P",
    running: true,
    retries: [],
    triggers: [{ id: "in", kind: "connector", connector: "gh", query: { search: `repo:${R} label:go` }, intervalSec: 60 }],
    steps: [
      { id: "assign", name: "Assign to you", kind: "action", connector: "gh", tool: "assign", input: { ref: "{{ref}}", logins: ["@me"] } },
      { id: "hold", name: "Hold", kind: "ask", question: "ok?", outputs: ["yes"] },
    ],
    edges: [
      { from: "in", to: "assign" },
      { from: "assign", output: "done", to: "hold" },
    ],
  } as never);
  f.addIssue(R, 1, { labels: ["go"], author: "owner", association: "OWNER", assignees: before });
  for (let i = 0; i < 4; i++) {
    clock.now += 61_000;
    e.tick();
    await e.idle();
  }
  const w = s.listWork({ limit: 10 })[0]!;
  return { f, e, w, assignees: () => f.issues.get(`${R}#1`)!.assignees };
}

describe("cancelling an item that assigned someone", () => {
  it("unassigns the connection's own login it added (@me), and keeps whoever was there before", async () => {
    const t = await assigned(["helper"]);
    expect(t.e.store.work(t.w.id)!.stage).toBe("needs_you");
    expect(t.assignees()).toEqual(["helper", "owner"]);
    expect(t.e.undoPlan(t.w.id).undo).toEqual([expect.objectContaining({ summary: expect.stringContaining("Unassign owner") })]);
    t.e.cancel(t.w.id);
    await t.e.idle();
    expect(t.e.store.work(t.w.id)!.stage).toBe("cancelled");
    expect(t.assignees()).toEqual(["helper"]);
  });

  it("leaves the assignment alone when that login was already assigned", async () => {
    const t = await assigned(["owner"]);
    expect(t.e.undoPlan(t.w.id).undo).toEqual([]);
    t.e.cancel(t.w.id);
    await t.e.idle();
    expect(t.assignees()).toEqual(["owner"]);
  });
});
