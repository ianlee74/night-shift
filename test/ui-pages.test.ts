import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addOlder, takeNewest, type Paged } from "../src/renderer/pages/newest-list.js";
import { fieldsOf, priceOf } from "../src/renderer/pages/settings/price-fields.js";
import { axis } from "../src/renderer/pages/spend/chart-size.js";
import { dayStart, lastTwoWeeks, rangeOf } from "../src/renderer/pages/spend/range.js";
import { allLoaded, chipCount, stageOfChip } from "../src/renderer/pages/work/chips.js";
import { columnsFor, leadColumns } from "../src/renderer/pages/work/columns.js";
import { notSaved, type LiveStep } from "../src/renderer/pages/work/live-steps.js";
import { keepLabel } from "../src/renderer/cancel-choices.js";

const list = (from: number, to: number, more: boolean): Paged<{ id: number }> => ({ rows: Array.from({ length: from - to + 1 }, (_, i) => ({ id: from - i })), more });

describe("a newest-first list that gains rows while you read", () => {
  it("adds what's new at the top and keeps the pages loaded further back", () => {
    const read = addOlder(list(100, 51, true), 51, list(50, 1, false));
    const next = takeNewest(read, list(103, 54, true));
    expect(next.rows.map((r) => r.id)).toEqual(list(103, 1, false).rows.map((r) => r.id));
    expect(next.more).toBe(false);
  });
  it("starts over when so much is new that the page doesn't reach the old rows", () => {
    expect(takeNewest(list(50, 1, false), list(200, 101, true))).toEqual(list(200, 101, true));
  });
  it("drops an older page for a list that changed meanwhile", () => {
    const other = list(30, 21, true);
    expect(addOlder(other, 51, list(50, 41, true))).toBe(other);
  });
});

describe("Spend's ranges over a clock change", () => {
  const was = process.env.TZ;
  beforeAll(() => void (process.env.TZ = "America/New_York"));
  afterAll(() => {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  });
  // The clocks go forward on 8 March 2026 and back on 1 November 2026.
  it("starts at local midnight", () => {
    for (const now of [new Date(2026, 2, 10, 15), new Date(2026, 10, 3, 15)]) {
      const { from } = rangeOf("7d", { from: "", to: "" }, now.getTime());
      expect(new Date(from).getHours()).toBe(0);
      expect(from).toBe(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime());
    }
  });
  it("includes the whole of a custom end day of 23 or 25 hours", () => {
    expect(rangeOf("custom", { from: "2026-03-07", to: "2026-03-08" }, 0)).toEqual({ from: new Date(2026, 2, 7).getTime(), to: new Date(2026, 2, 9).getTime() });
    expect(rangeOf("custom", { from: "2026-11-01", to: "2026-11-01" }, 0).to).toBe(new Date(2026, 10, 2).getTime());
    expect(dayStart(new Date(2026, 10, 1, 0, 30).getTime(), 1)).toBe(new Date(2026, 10, 2).getTime());
    expect(lastTwoWeeks(new Date(2026, 2, 15, 0, 30).getTime())).toEqual({ from: "2026-03-02", to: "2026-03-15" });
  });
});

describe("the chart's axis", () => {
  it("uses round steps", () => {
    expect(axis(0.024)).toEqual({ ticks: [0, 0.01, 0.02, 0.03], top: 0.03, digits: 2 });
    expect(axis(0.0021).ticks).toEqual([0, 0.001, 0.002, 0.003]);
    expect(axis(37).ticks).toEqual([0, 10, 20, 30, 40]);
    expect(axis(0.8).ticks).toEqual([0, 0.2, 0.4, 0.6, 0.8]);
  });
  it("never puts a part of a call on the axis", () => expect(axis(2, true).ticks).toEqual([0, 1, 2]));
  it("covers the highest bar", () => {
    for (let v = 0.0003; v < 5000; v *= 1.37) {
      const a = axis(v);
      expect(a.top).toBeGreaterThanOrEqual(v * (1 - 1e-6));
      expect(a.ticks.length).toBeLessThanOrEqual(6);
    }
  });
});

describe("Work's chips and columns", () => {
  it("asks the engine for a finished stage rather than paging through everything", () => {
    expect([stageOfChip("failed"), stageOfChip("done"), stageOfChip("cancelled"), stageOfChip("all"), stageOfChip("needs")]).toEqual(["failed", "done", "cancelled", null, null]);
    expect(["active", "needs", "running", "waiting"].every((c) => allLoaded(c as never))).toBe(true);
  });
  it("shows a number only where it's the whole number, or says there is more", () => {
    expect(chipCount("active", false, 3, true)).toBe("3");
    expect(chipCount("failed", false, 3, true)).toBeNull();
    expect(chipCount("failed", true, 25, true)).toBe("25+");
    expect(chipCount("done", true, 8, false)).toBe("8");
    expect(chipCount("all", true, 25, true)).toBeNull();
  });
  it("drops columns the inspector shows before Cost is cut off", () => {
    expect(columnsFor(0, true)).toEqual({ ref: true, step: true, runTime: true });
    expect(columnsFor(720, true)).toEqual({ ref: true, step: false, runTime: false });
    expect(columnsFor(1200, false)).toEqual({ ref: true, step: false, runTime: false });
    expect(leadColumns(columnsFor(1200, true))).toBe(7);
  });
  it("doesn't offer to keep a failed item running", () => {
    expect(keepLabel("failed")).toBe("Leave it as it is");
    expect(keepLabel("running")).toBe("Keep running");
  });
});

describe("Spend's figures", () => {
  it("doesn't colour a cost that is new as if it were worse", async () => {
    const FILE: string = "../src/renderer/pages/spend/shared.tsx";
    const { Stat } = (await import(FILE)) as { Stat: never };
    const html = (cur: number, prev: number) => renderToStaticMarkup(createElement(Stat, { label: "Cost", value: "$1", cur, prev, lowerIsBetter: true } as never));
    expect(html(1, 0)).toContain('<div class="delta">new</div>');
    expect(html(2, 1)).toContain("trend bad");
  });
  it("can show a chart as a table", async () => {
    const FILE: string = "../src/renderer/pages/spend/shared.tsx";
    const { Chart } = (await import(FILE)) as { Chart: never };
    const html = renderToStaticMarkup(createElement(Chart, { s: { bucket: "day", keys: ["a"], points: [{ start: 0, values: { a: 1 } }] }, format: String, aria: "Cost", empty: "None" } as never));
    expect(html).toContain("Show as table");
  });
});

describe("Help", () => {
  it("gives a heading the same id in its section as in the whole guide, which the contents link to", async () => {
    const { readFileSync } = await import("node:fs");
    const { headings } = await import("../src/shared/markdown.js");
    const FILE: string = "../src/renderer/pages/Help.tsx";
    const { sections } = (await import(FILE)) as { sections(src: string): { text: string }[] };
    const guide = readFileSync("docs/USER-GUIDE.md", "utf8");
    expect(sections(guide).flatMap((s) => headings(s.text).map((h) => h.id))).toEqual(headings(guide).map((h) => h.id));
  });
});

describe("names and labels", () => {
  const read = (f: string) => readFileSync(`src/renderer/${f}`, "utf8");
  it("shows a pipeline's name, not its id, in Spend's Breakdown", () => {
    expect(read("pages/spend/Summary.tsx")).toContain('by === "pipeline" ? pipelineName(b.key)');
  });
  it("has the switch for writing step descriptions with the plan and the jobs", () => {
    const src = read("pages/settings/Ai.tsx");
    expect(src).toContain('label="Write missing step descriptions"');
    expect(src).toContain('call("describe.set", { auto })');
    expect(src).toContain('v !== "accounts" && <Describing />');
  });
  it("draws the Assistant's conversation without the box's text, so typing doesn't redraw it", () => {
    expect(read("assistant/EntryView.tsx")).toContain("EntryView = memo(");
    expect(read("assistant/Assistant.tsx")).not.toMatch(/setText/);
  });
});

describe("a running item's steps", () => {
  const step = (text: string, session = "a"): LiveStep => ({ type: "text", text, session });
  const texts = (xs: LiveStep[]) => xs.map((s) => s.text);

  it("shows only what the transcript doesn't have yet", () => {
    const live = ["2", "3", "4"].map((t) => step(t));
    const saved = (...t: string[]) => [{ session: "a", steps: t.map((x) => ({ type: "text", text: x })) }];
    expect(notSaved(live, saved("1", "2", "3", "4"))).toEqual([]);
    // The file was a step behind: that step isn't lost.
    expect(texts(notSaved(live, saved("1", "2", "3")))).toEqual(["4"]);
    expect(texts(notSaved(live, saved("1")))).toEqual(["2", "3", "4"]);
    expect(texts(notSaved(live, []))).toEqual(["2", "3", "4"]);
    // The same step twice in a row, saved once so far.
    expect(texts(notSaved([step("x"), step("x")], saved("x")))).toEqual(["x"]);
  });
  it("tells sessions apart, and follows a run that moved to another account", () => {
    const live = [step("1"), step("1", "b"), step("2"), step("2", "b")];
    expect(notSaved(live, [{ session: "a", steps: [step("1"), step("2")] }])).toEqual([live[1], live[3]]);
    const moved = [step("1"), step("2"), step("3")];
    expect(texts(notSaved(moved, [{ session: "a", steps: [step("1")] }, { session: "new", steps: [step("2")] }]))).toEqual(["3"]);
  });
});

describe("a model's price boxes", () => {
  it("show what was saved, so nothing is left unsaved after a save", () => {
    const typed = { ...fieldsOf({ input: 3 }), input: "3.0", output: "15.50" };
    const saved = priceOf(typed)!;
    expect(saved).toEqual({ input: 3, output: 15.5 });
    expect(fieldsOf(saved)).toMatchObject({ input: "3", output: "15.5", image: "" });
    expect(priceOf(fieldsOf({ input: 1, longContext: { above: 200000, input: 2 } }))).toEqual({ input: 1, longContext: { above: 200000, input: 2 } });
    expect(priceOf(fieldsOf(undefined))).toBeNull();
  });
});

describe("Spend's filters", () => {
  it("are there before the calls are, so a change of filter doesn't take them away", async () => {
    const CALLS: string = "../src/renderer/pages/spend/Calls.tsx";
    const { Calls } = await import(CALLS);
    const html = renderToStaticMarkup(createElement(Calls));
    for (const label of ["Pipeline", "Step", "Model", "Outcome"]) expect(html).toContain(`<label>${label}<select>`);
    expect(html).not.toContain("Nothing is running");
    expect(html).not.toContain("No AI calls match");
  });
  it("keep the last figures up, so Stack by and By stay on the page", () => {
    for (const f of ["Summary", "ApiUsage"]) expect(readFileSync(`src/renderer/pages/spend/${f}.tsx`, "utf8")).toMatch(/useCall<.*\{ keep: project\.id \?\? "all projects" \}/);
  });
});
