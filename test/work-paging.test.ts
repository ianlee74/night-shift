import { describe, expect, it } from "vitest";
import { PAGE, mergeRows, nextShown, pageOf, wantMore } from "../src/renderer/pages/work/paging.js";
import type { Need, WorkItem } from "../src/renderer/pages/work/types.js";

const item = (id: number, title = `w${id}`): WorkItem => ({ id, pipeline: "p", stage: "building", title, type: null, target: null, reason: null, running: false, updatedAt: 0, createdAt: 0, stageSince: 0 });
const need = (work_id: number): Need => ({ id: work_id, work_id, stage: "needs_you", worker: "x", question: "ok?", choices: null, status: "open", created_at: 5, pipeline: "p", workTitle: `n${work_id}`, actions: [] });

describe("pageOf", () => {
  it("slices to shown and flags more only when data is longer", () => {
    expect(pageOf([1, 2, 3], 2)).toEqual({ rows: [1, 2], more: true });
    expect(pageOf([1, 2], 2)).toEqual({ rows: [1, 2], more: false });
    expect(pageOf([1], 2)).toEqual({ rows: [1], more: false });
    expect(pageOf(null, 2)).toEqual({ rows: [], more: false });
  });
});

describe("scroll paging", () => {
  it("loads 25 at a time", () => {
    expect(PAGE).toBe(25);
    expect(nextShown(25)).toBe(50);
  });
  it("wantMore is true only near the end, idle, with an answer for the current shown that holds more", () => {
    const ok = { nearEnd: true, loading: false, loaded: 26, shown: 25 };
    expect(wantMore(ok)).toBe(true);
    expect(wantMore({ ...ok, nearEnd: false })).toBe(false);
    expect(wantMore({ ...ok, loading: true })).toBe(false);
    expect(wantMore({ ...ok, loaded: null })).toBe(false);
    expect(wantMore({ ...ok, loaded: 25 })).toBe(false);
    expect(wantMore({ ...ok, shown: 50 })).toBe(false);
  });
});

describe("mergeRows", () => {
  it("dedupes preferring the page row, adds need rows, sorts newest first", () => {
    const out = mergeRows([item(9, "page"), item(7)], [item(9, "active"), item(2)], [need(7), need(5), need(2)]);
    expect(out.map((w) => w.id)).toEqual([9, 7, 5, 2]);
    expect(out[0]!.title).toBe("page");
    expect(out[2]).toMatchObject({ stage: "needs_you", title: "n5" });
  });
  it("leaves more to pageOf: active rows don't change it", () => {
    const page = pageOf([item(3), item(2)], 2);
    mergeRows(page.rows, [item(1)], []);
    expect(page.more).toBe(false);
  });
});
