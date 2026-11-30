import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AppSettingsSchema, saveAppSettings } from "../src/appSettings.js";
import { NightShift } from "../src/nightShift.js";
import { orderQueue } from "../src/queue.js";
import { queueRows } from "../src/queueView.js";
import { Store } from "../src/store.js";
import { FakeGitHub, FakeRunner, fakeWorktrees } from "./fakes.js";

const R = "o/game";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ap-queue-"));
process.env.NIGHTSHIFT_HOME = home;
const cfgFile = path.join(home, "project.yaml");
fs.writeFileSync(
  cfgFile,
  `version: 1
name: T
repos:
  - { repo: ${R}, short: game, default: true, workers_start_here: true }
jobs:
  triage: { enabled: false }
  implementation: { cap_per_instance: 1 }
  pull_requests: { enabled: false }
`,
);

const issue = (n: number, created: string) => ({ repo: R, number: n, created_at: created });

describe("orderQueue", () => {
  it("puts ordered tickets first in that order, then the rest oldest first, ignoring stale refs and case", () => {
    const items = [issue(1, "2026-01-01"), issue(2, "2026-01-02"), issue(3, "2026-01-03"), issue(4, "2026-01-04")];
    const out = orderQueue(items, ["O/Game#3", "o/game#99", "o/game#1"]).map((i) => i.number);
    expect(out).toEqual([3, 1, 2, 4]);
    expect(orderQueue(items, []).map((i) => i.number)).toEqual([1, 2, 3, 4]);
  });
});

describe("stored order", () => {
  it("survives reopening the database, and is per project and job", () => {
    const file = path.join(home, "order.db");
    const a = new Store(file);
    a.setQueueOrder(R, "implementation", [`${R}#2`, `${R}#1`]);
    a.setQueueOrder(R, "triage", [`${R}#5`]);
    a.close();
    const b = new Store(file);
    expect(b.queueOrder(R, "implementation")).toEqual([`${R}#2`, `${R}#1`]);
    expect(b.queueOrder(R, "triage")).toEqual([`${R}#5`]);
    expect(b.queueOrder("o/other", "triage")).toEqual([]);
    b.setQueueOrder(R, "implementation", [`${R}#1`]);
    expect(b.queueOrder(R, "implementation")).toEqual([`${R}#1`]);
    b.close();
  });

  it("gives each row its state for the Overview", () => {
    const store = new Store(":memory:");
    const base = { short: "", repo: R, title: "", url: "", assignees: [] as string[], question: false, hasPr: false };
    const rows = queueRows(store, R, "implementation", [
      { ...base, ref: `${R}#1`, number: 1, created_at: "2026-01-01" },
      { ...base, ref: `${R}#2`, number: 2, created_at: "2026-01-02", assignees: ["ann"] },
      { ...base, ref: `${R}#3`, number: 3, created_at: "2026-01-03", hasPr: true },
      { ...base, ref: `${R}#4`, number: 4, created_at: "2026-01-04", question: true },
    ]);
    expect(rows.map((r) => r.status)).toEqual(["queued", "assigned", "has-pr", "question"]);
    expect(rows[1]!.note).toBe("Assigned to ann");
  });
});

function world(entry: { automation: boolean; paused?: string[] }) {
  saveAppSettings(AppSettingsSchema.parse({ projects: [{ repo: R, checkout: os.tmpdir(), config_override: cfgFile, paused: [], ...entry }] }));
  const f = new FakeGitHub("bot");
  f.perms.set("owner", "admin");
  for (const n of [1, 2, 3]) f.addIssue(R, n, { labels: ["ai-ready"] });
  const runner = new FakeRunner();
  const store = new Store(":memory:");
  const ap = new NightShift({
    store,
    gh: f.asGitHub(),
    runner,
    instance: "bot@pc",
    login: "bot",
    log: () => {},
    skipAuthCheck: true,
    worktrees: fakeWorktrees().ops,
  } as never);
  const started = () => runner.started.map((r) => r.prompt.split("\n")[0]);
  return { f, runner, store, ap, started };
}

describe("implementation order and Start now", () => {
  it("a cycle takes the owner's first ticket, not the oldest", async () => {
    const w = world({ automation: true });
    w.store.setQueueOrder(R, "implementation", [`${R}#3`]);
    await w.ap.tick({ force: true });
    expect(w.started()).toEqual(["/github-automation:implement game#3"]);
  });

  it("Start now goes past the cap, and works while the job is paused here", async () => {
    const w = world({ automation: true });
    await w.ap.tick({ force: true });
    expect(w.started()).toEqual(["/github-automation:implement game#1"]);
    await w.ap.tick({ force: true });
    expect(w.runner.started).toHaveLength(1); // at the cap of 1
    expect(await w.ap.startNow(R, "implementation", `${R}#3`)).toEqual({ ok: true });
    expect(w.started()).toEqual(["/github-automation:implement game#1", "/github-automation:implement game#3"]);
    expect(w.f.issues.get(`${R}#3`)!.assignees).toEqual(["bot"]);

    const paused = world({ automation: true, paused: ["implementation"] });
    expect(await paused.ap.startNow(R, "implementation", `${R}#2`)).toEqual({ ok: true });
    expect(paused.started()).toEqual(["/github-automation:implement game#2"]);
  });

  it("Start now refuses with automation off and writes nothing", async () => {
    const w = world({ automation: false });
    const r = await w.ap.startNow(R, "implementation", `${R}#1`);
    expect(r).toMatchObject({ error: expect.stringMatching(/Automation is off/) });
    expect(w.f.writes).toEqual([]);
    expect(w.runner.started).toEqual([]);
  });

  it("Start now refuses tickets that aren't startable", async () => {
    const w = world({ automation: true });
    w.f.issues.get(`${R}#2`)!.assignees = ["ann"];
    w.f.addIssue(R, 9, { labels: ["bug"] });
    expect(await w.ap.startNow(R, "implementation", `${R}#2`)).toMatchObject({ error: expect.stringMatching(/assigned to ann/) });
    expect(await w.ap.startNow(R, "implementation", `${R}#9`)).toMatchObject({ error: expect.stringMatching(/isn't in the implementation queue/) });
    expect(await w.ap.startNow(R, "implementation", "x/y#1")).toMatchObject({ error: expect.stringMatching(/isn't a ticket/) });
    expect(await w.ap.startNow(R, "triage", `${R}#1`)).toMatchObject({ error: expect.stringMatching(/off for everyone/) });
    expect(w.runner.started).toEqual([]);
  });
});
