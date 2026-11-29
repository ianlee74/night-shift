import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.js";
import { Store } from "../src/store.js";

const TOKEN = "a".repeat(64);
const store = new Store(":memory:");
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  store.insertRun({
    id: "run-1", project: "a/b", job: "triage", ticket: "game#1", pr: null, instance: "me@box",
    provider_session_id: null, worktree: null, branch: null, status: "finished", outcome: "ready",
    report_json: null, started_at: "2026-11-28T09:00:00Z", ended_at: "2026-11-28T09:10:00Z",
    transcript_path: null, parent_run_id: null,
  });
  store.addEvent({ run_id: "run-1", kind: "run", message: "Triaged 50% of game#1_x" });
  app = await buildServer({
    store, token: TOKEN, port: 4317, instance: "me@box", startedAt: "now",
    getOverview: () => null, refreshOverview: async () => {}, shutdown: () => {},
  });
});
afterAll(async () => {
  await app.close();
  store.close();
});

const host = { host: "127.0.0.1:4317" };

describe("server", () => {
  it("rejects API calls without the token", async () => {
    expect((await app.inject({ url: "/api/overview", headers: host })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/overview", headers: { ...host, authorization: `Bearer ${"b".repeat(64)}` } })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/shutdown", headers: host })).statusCode).toBe(401);
  });

  it("rejects other Host headers even with the token", async () => {
    const r = await app.inject({ url: "/api/overview", headers: { host: "evil.example:4317", authorization: `Bearer ${TOKEN}` } });
    expect(r.statusCode).toBe(421);
  });

  it("serves runs with the token", async () => {
    const auth = { ...host, authorization: `Bearer ${TOKEN}` };
    const list = await app.inject({ url: "/api/runs?q=game%231", headers: auth });
    expect(list.statusCode).toBe(200);
    expect(list.json().total).toBe(1);
    const none = await app.inject({ url: "/api/runs?q=%25", headers: auth });
    expect(none.json().total).toBe(0); // LIKE wildcards are escaped
    const one = await app.inject({ url: "/api/runs/run-1", headers: auth });
    expect(one.json().events).toHaveLength(1);
    expect((await app.inject({ url: "/api/runs/missing", headers: auth })).statusCode).toBe(404);
  });
});
