import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { adoptedBody } from "../src/adopt.js";
import { saveAppSettings, AppSettingsSchema } from "../src/appSettings.js";
import { NightShift } from "../src/nightShift.js";
import { Store } from "../src/store.js";
import { FakeGitHub, FakeRunner, makePR } from "./fakes.js";

const R = "o/game";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ap-gate-"));
process.env.NIGHTSHIFT_HOME = home;
const cfgFile = path.join(home, "project.yaml");
fs.writeFileSync(cfgFile, `version: 1\nname: T\nrepos:\n  - { repo: ${R}, short: game, default: true, workers_start_here: true }\n`);

function world(entry: { automation: boolean; paused: string[] }) {
  saveAppSettings(
    AppSettingsSchema.parse({
      projects: [{ repo: R, checkout: os.tmpdir(), config_override: cfgFile, ...entry }],
    }),
  );
  const f = new FakeGitHub("bot");
  f.addIssue(R, 1, { labels: ["needs-triage"] });
  f.addIssue(R, 2, { labels: ["ai-ready"] });
  f.prs.push(
    makePR({ repo: R, number: 3, labels: ["ai-session"], body: adoptedBody("x", { runId: "r3", ticket: `${R}#2`, instance: "bot@pc", playerFacing: false }) }),
  );
  const runner = new FakeRunner();
  const ap = new NightShift({ store: new Store(":memory:"), gh: f.asGitHub(), runner, instance: "bot@pc", login: "bot", log: () => {}, skipAuthCheck: true });
  return { f, runner, ap };
}

describe("automation gate", () => {
  it("with automation off, a forced tick and recovery write nothing and start nothing", async () => {
    const w = world({ automation: false, paused: [] });
    await w.ap.recover();
    await w.ap.tick();
    await w.ap.tick({ force: true });
    await w.ap.tick({ force: true, project: R, job: "pull_requests" });
    expect(w.f.writes).toEqual([]);
    expect(w.runner.started).toEqual([]);
  });

  it("with every job paused, a forced tick writes nothing", async () => {
    const w = world({ automation: true, paused: ["triage", "implementation", "pull_requests"] });
    await w.ap.tick({ force: true });
    expect(w.f.writes).toEqual([]);
    expect(w.runner.started).toEqual([]);
  });

  it("unpausing only the PR job lets it merge and nothing else run", async () => {
    const w = world({ automation: true, paused: ["triage", "implementation"] });
    await w.ap.tick({ force: true });
    expect(w.f.merges.map((m) => m.n)).toEqual([3]);
    expect(w.runner.started).toEqual([]);
    expect(w.f.writes.some((x) => x.includes("#1") || x.includes("assign"))).toBe(false);
  });
});
