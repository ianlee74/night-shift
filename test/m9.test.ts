import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inQuiet, Notifier, type Notice } from "../src/host/notifier.js";
import { loadWindowState, saveWindowState } from "../src/main/window-state.js";

function fakeStore() {
  const settings = new Map<string, unknown>();
  const needs: { id: number; work_id: number; question: string }[] = [];
  const work = new Map<number, { title: string; reason?: string }>();
  return {
    needs,
    work,
    store: {
      listNeeds: () => needs,
      work: (id: number) => work.get(id),
      setting: (k: string, f: unknown) => (settings.has(k) ? settings.get(k) : f),
      setSetting: (k: string, v: unknown) => settings.set(k, v),
    } as any,
  };
}

describe("notifier", () => {
  let now = new Date(2026, 0, 5, 12, 0).getTime();
  beforeEach(() => {
    vi.useFakeTimers();
    now = new Date(2026, 0, 5, 12, 0).getTime();
    vi.setSystemTime(now);
  });
  afterEach(() => vi.useRealTimers());

  it("sends the first notice at once and batches the rest for a minute", () => {
    const f = fakeStore();
    const sent: Notice[] = [];
    const n = new Notifier(f.store, (x) => sent.push(x), () => now);
    f.work.set(1, { title: "Ticket A" });
    f.needs.push({ id: 10, work_id: 1, question: "Post this reply?" });
    n.onTopic("needs.changed", {});
    expect(sent).toEqual([{ title: "Night Shift needs you", body: "Ticket A: Post this reply?", page: "needs", work: 1 }]);

    f.needs.push({ id: 11, work_id: 1, question: "Q2" }, { id: 12, work_id: 1, question: "Q3" });
    n.onTopic("needs.changed", {});
    f.work.set(2, { title: "Doc B", reason: "disk full" });
    n.onTopic("work.changed", { id: 2, stage: "failed" });
    expect(sent).toHaveLength(1);
    now += 60_000;
    vi.advanceTimersByTime(60_000);
    expect(sent[1]).toEqual({ title: "Night Shift needs you", body: "2 things need you\nFailed: Doc B: disk full", page: "needs" });
  });

  it("ignores needs already open at start, other stages, and repeats", () => {
    const f = fakeStore();
    f.needs.push({ id: 1, work_id: 1, question: "old" });
    const sent: Notice[] = [];
    const n = new Notifier(f.store, (x) => sent.push(x), () => now);
    n.onTopic("needs.changed", {});
    n.onTopic("work.changed", { id: 1, stage: "done" });
    n.onTopic("run.event", {});
    expect(sent).toEqual([]);
  });

  it("drops notices when turned off and holds them in quiet hours", () => {
    const f = fakeStore();
    const sent: Notice[] = [];
    const n = new Notifier(f.store, (x) => sent.push(x), () => now);
    n.setSettings({ enabled: false });
    n.onTopic("work.changed", { id: 3, stage: "failed" });
    expect(sent).toEqual([]);
    n.setSettings({ enabled: true, quiet: { from: "11:30", to: "12:30" } });
    n.onTopic("work.changed", { id: 4, stage: "failed" });
    expect(sent).toEqual([]);
    // Still quiet a minute later; sent once quiet hours end.
    for (let i = 0; i < 30; i++) {
      now += 60_000;
      vi.advanceTimersByTime(60_000);
    }
    expect(sent).toEqual([{ title: "Night Shift: work failed", body: "Failed: Work 4", page: "work", work: 4 }]);
    expect(() => n.setSettings({ quiet: { from: "late", to: "7" } })).toThrow(/HH:MM/);
  });

  it("handles quiet hours past midnight", () => {
    const q = { from: "22:00", to: "07:00" };
    expect(inQuiet(q, new Date(2026, 0, 1, 23, 0))).toBe(true);
    expect(inQuiet(q, new Date(2026, 0, 1, 6, 59))).toBe(true);
    expect(inQuiet(q, new Date(2026, 0, 1, 7, 0))).toBe(false);
    expect(inQuiet(null, new Date())).toBe(false);
  });
});

describe("window state", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-win-"));
  const file = path.join(dir, "w.json");
  const screen = [{ x: 0, y: 0, width: 1920, height: 1080 }];

  it("round-trips and drops positions off every display", () => {
    expect(loadWindowState(file, screen)).toEqual({ width: 1280, height: 820 });
    saveWindowState(file, { x: 100, y: 50, width: 1400, height: 900, maximized: true });
    expect(loadWindowState(file, screen)).toEqual({ x: 100, y: 50, width: 1400, height: 900, maximized: true });
    saveWindowState(file, { x: 3000, y: 50, width: 500, height: 400 });
    expect(loadWindowState(file, screen)).toEqual({ width: 900, height: 600, maximized: false });
    fs.writeFileSync(file, "not json");
    expect(loadWindowState(file, screen)).toEqual({ width: 1280, height: 820 });
  });
});

describe("notifier attention", () => {
  it("reports open needs and the flash setting only when they change", () => {
    const f = fakeStore();
    const got: { count: number; flash: boolean }[] = [];
    const n = new Notifier(f.store, () => {}, () => 0, (a) => got.push(a));
    n.refreshAttention();
    n.refreshAttention();
    f.needs.push({ id: 1, work_id: 1, question: "ok?" });
    n.onTopic("needs.changed", {});
    n.setSettings({ flash: false });
    expect(got).toEqual([
      { count: 0, flash: true },
      { count: 1, flash: true },
      { count: 1, flash: false },
    ]);
    n.stop();
  });
});
