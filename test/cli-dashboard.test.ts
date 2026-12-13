import { describe, expect, it } from "vitest";
import { diffEvents, jsonLine, leftIds, plainLine, render, summaryLine, type Snapshot } from "../src/cli/dashboard.js";
import type { AppStatus } from "../src/shared/protocol.js";

const status = (o: Partial<AppStatus> = {}): AppStatus => ({ version: "1.0.0", home: "C:/ns", pid: 1, startedAt: "", uptimeSec: 3720, node: "22", electron: null, paused: false, pausedProjects: [], pausedPipelines: [], storage: { driver: "node:sqlite", sqlite: "3" }, ...o });
const snap = (o: Partial<Snapshot> = {}): Snapshot => ({
  at: Date.parse("2026-12-13T18:00:02Z"),
  status: status(),
  pipelines: [{ id: "support", running: true, inFlight: 1, needsYou: 0, today: 4, avgUsd: 0.5, avgMs: 90_000, finished: 2 }],
  view: ["support"],
  items: [],
  needs: [],
  limits: [],
  ...o,
});
const item = (id: number, o: Record<string, unknown> = {}) => ({ id, pipeline: "support", stage: "running", title: "Fix login", steps: [{ step: "build", status: "running" }], ...o });

describe("diffEvents", () => {
  it("has nothing to say about the first poll", () => {
    expect(diffEvents(null, snap({ items: [item(1)] }))).toEqual([]);
  });

  it("reports started, moved, needs you, finished, pipeline state, limits and the engine pause", () => {
    const prev = snap({ items: [item(42), item(43), item(44)], limits: [{ kind: "provider", name: "claude", state: "ok" }] });
    const next = snap({
      items: [item(42, { steps: [{ step: "review", status: "running" }] }), item(43, { stage: "needs_you", steps: [] }), item(45)],
      needs: [{ id: 17, work_id: 43, kind: "fn", question: "Post reply?", actions: [{}] }],
      pipelines: [{ id: "support", running: true, paused: true, heldBy: "pipeline" }],
      limits: [{ kind: "provider", name: "claude", state: "blocked", detail: "5-hour limit" }],
      status: status({ paused: true }),
    });
    const ev = diffEvents(prev, next, { 44: "done" });
    const by = (t: string) => ev.filter((e) => e.type === t);
    expect(by("item.started").map((e) => e.item)).toEqual([45]);
    expect(by("item.step").map((e) => [e.item, e.step])).toEqual([[42, "review"]]);
    expect(by("item.needs-you")[0]).toMatchObject({ item: 43, need: 17 });
    expect(by("item.needs-you")[0]!.text).toContain("approval");
    expect(by("item.needs-you")[0]!.text).toContain("ns approve 17");
    expect(by("item.finished").map((e) => [e.item, e.stage])).toEqual([[44, "done"]]);
    expect(by("pipeline.state")[0]!.text).toContain("paused");
    expect(by("limit")[0]!.text).toContain("blocked");
    expect(by("engine")[0]!.text).toContain("paused");
    expect(leftIds(prev, next).sort()).toEqual([44]);
  });

  it("reports a limit clearing and the engine resuming", () => {
    const prev = snap({ limits: [{ kind: "provider", name: "claude", state: "blocked" }], status: status({ paused: true }) });
    const ev = diffEvents(prev, snap());
    expect(ev.map((e) => e.type).sort()).toEqual(["engine", "limit"]);
  });
});

describe("render", () => {
  const big = snap({
    status: status({ headless: true, focus: ["support"] }),
    items: [item(42)],
    needs: [{ id: 17, work_id: 42, kind: "decide", question: "Which branch?" }],
  });

  it("shows the header, focus, pipelines, needs-you hints and footer", () => {
    const text = render(big, { width: 120, height: 40, color: false, events: [{ at: 0, type: "engine", text: "hello" }] });
    expect(text).toContain("headless");
    expect(text).toContain("up 1h 2m");
    expect(text).toContain("Focus: support");
    expect(text).toContain("Needs you");
    expect(text).toContain("ns approve <id>");
    expect(text).toContain("hello");
    expect(text).toContain("q quit");
  });

  it("cuts every line to the width and has no ANSI without color", () => {
    const text = render(big, { width: 70, height: 40, color: false });
    for (const l of text.split("\n")) expect(l.length).toBeLessThanOrEqual(70);
    expect(text).not.toContain("\x1b");
    expect(render(big, { width: 70, height: 40, color: true })).toContain("\x1b[");
  });

  it("keeps the small layout to header, pipelines and counts", () => {
    const text = render(big, { width: 50, height: 10, color: false });
    expect(text).toContain("support");
    expect(text).not.toContain("Running items");
    expect(text).not.toContain("Recent events");
  });
});

describe("lines", () => {
  const e = { at: Date.parse("2026-12-13T18:00:02Z"), type: "item.started" as const, item: 42, pipeline: "support", text: '#42 started  support  "Fix login"' };
  it("prints a plain line and a JSON line", () => {
    expect(plainLine(e)).toBe('2026-12-13T18:00:02Z  #42 started  support  "Fix login"');
    expect(JSON.parse(jsonLine(e))).toEqual({ at: "2026-12-13T18:00:02Z", type: "item.started", item: 42, pipeline: "support", text: e.text });
  });
  it("summarises", () => {
    expect(summaryLine(snap({ items: [item(1), item(2)], needs: [{ id: 1, work_id: 1, kind: "ask", question: "?" }] }))).toBe("1 pipeline · 2 in flight · 1 needs you · limits ok");
  });
});
