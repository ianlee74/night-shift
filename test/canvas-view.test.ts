import { describe, expect, it } from "vitest";
import { boxes } from "../src/renderer/pages/pipeline/boxes.js";
import { bypasses } from "../src/renderer/pages/pipeline/bypass.js";
import { boxName, boxTowards, fitZoom, INSPECTOR, inspectorWidth, nextZoom, originOf, outline, PAD, pointAt, routeKey, scrollAfterZoom, ZOOMS } from "../src/renderer/pages/pipeline/canvas-view.js";
import { latest } from "../src/renderer/pages/pipeline/latest.js";
import { readChoices, readDelays, shownText, writeChoices, writeDelays } from "../src/renderer/pages/pipeline/raw-text.js";
import { freshName, rowsProblem, shownRows, valueOf } from "../src/renderer/pages/pipeline/rows.js";
import type { Pipeline } from "../src/renderer/pages/pipeline/types.js";

const p = {
  id: "p",
  name: "P",
  running: false,
  retries: [],
  triggers: [{ id: "t", name: "Issues", kind: "connector", x: 0, y: 0 }],
  steps: [
    { id: "a", name: "Sort", kind: "decision", method: "ai", outputs: ["bug", "other"], x: 300, y: 0 },
    { id: "b", name: "Fix", kind: "build", prompt: "x", x: 600, y: 0 },
    { id: "c", name: "Reply", kind: "action", x: 600, y: 200, disabled: true },
  ],
  subpipelines: [{ id: "s", name: "Errors", x: 0, y: 400 }],
  edges: [
    { from: "t", to: "a" },
    { from: "a", output: "bug", to: "b" },
    { from: "a", output: "other", to: "c" },
    { from: "b", output: "error", to: "s" },
  ],
} as unknown as Pipeline;
const all = boxes(p);

describe("dragging past the left edge (B13)", () => {
  const view = { left: 0, top: 0, scrollLeft: 0, scrollTop: 0 };
  /** Where the box ends up after the pointer goes to x=-70 and then only trembles there. */
  const drag = (held: boolean) => {
    const start = originOf([{ x: 0, y: 0 }]);
    const grab = pointAt({ clientX: PAD, clientY: PAD }, view, start, 1).x;
    let x = 0;
    for (let i = 0; i < 8; i++) x = pointAt({ clientX: -70 + (i % 2), clientY: PAD }, view, held ? start : originOf([{ x, y: 0 }]), 1).x - grab;
    return x;
  };
  it("stays under the pointer when the origin is held, as the canvas does", () => {
    expect(drag(true)).toBe(-109);
    expect(drag(false)).toBeLessThan(-500);
  });
});

describe("zoom", () => {
  it("steps between its zooms, and stops at the ends", () => {
    expect(nextZoom(1, 1)).toBe(1.25);
    expect(nextZoom(0.42, -1)).toBe(0.35);
    expect(nextZoom(ZOOMS.at(-1)!, 1)).toBe(ZOOMS.at(-1));
    expect(nextZoom(ZOOMS[0]!, -1)).toBe(ZOOMS[0]);
  });
  it("fits a large pipeline and never blows a small one up", () => {
    expect(fitZoom({ w: 2000, h: 500 }, { w: 1000, h: 500 })).toBe(0.5);
    expect(fitZoom({ w: 200, h: 100 }, { w: 1000, h: 500 })).toBe(1);
  });
  it("keeps what's under the pointer under the pointer", () => {
    const origin = { ox: 40, oy: 40 };
    const at = (scrollLeft: number, zoom: number) => pointAt({ clientX: 300, clientY: 0 }, { left: 0, top: 0, scrollLeft, scrollTop: 0 }, origin, zoom).x;
    expect(at(scrollAfterZoom(500, 300, 1, 1.5), 1.5)).toBeCloseTo(at(500, 1));
  });
});

describe("the keyboard and the outline (U3)", () => {
  it("goes to the box an arrow points at", () => {
    expect(boxTowards(all, "t", "ArrowRight")).toBe("a");
    expect(boxTowards(all, "a", "ArrowRight")).toBe("b");
    expect(boxTowards(all, "b", "ArrowDown")).toBe("c");
    expect(boxTowards(all, "a", "ArrowLeft")).toBe("t");
    expect(boxTowards(all, "t", "ArrowUp")).toBeNull();
    expect(boxTowards(all, "b", "Home")).toBe("t");
    expect(boxTowards(all, "t", "x")).toBeNull();
  });
  it("names a box with its kind and state", () => {
    const by = (id: string) => all.find((b) => b.id === id)!;
    expect(boxName(by("t"))).toBe("Issues, Trigger");
    expect(boxName(by("c"), { problem: true, counts: { running: 0, needs_you: 2 } })).toBe("Reply, Action, turned off, has a problem, 2 need you");
  });
  it("lists every box with where its lines go", () => {
    expect(outline(p, all).map((r) => [r.id, r.goes])).toEqual([
      ["t", [{ output: "", to: ["Sort"] }]],
      ["a", [{ output: "bug", to: ["Fix"] }, { output: "other", to: ["Reply"] }]],
      ["b", [{ output: "error", to: ["Errors"] }]],
      ["c", []],
      ["s", []],
    ]);
  });
});

it("routes lines again only for what moves or rewires them (A10)", () => {
  const typed = { ...p, steps: p.steps.map((s) => ({ ...s, prompt: `${s.prompt}!`, name: `${s.name}!` })) };
  expect(routeKey(boxes(typed), typed.edges)).toBe(routeKey(all, p.edges));
  const moved = { ...p, steps: p.steps.map((s) => ({ ...s, x: s.x! + 10 })) };
  expect(routeKey(boxes(moved), moved.edges)).not.toBe(routeKey(all, p.edges));
  // What moves a port counts too: a new output, or a rule's.
  const wider = { ...p, steps: p.steps.map((s) => (s.id === "a" ? { ...s, outputs: ["new", ...(s.outputs ?? [])] } : s)) };
  expect(routeKey(boxes(wider), wider.edges)).not.toBe(routeKey(all, p.edges));
  // A step turned off is passed by lines of its own, routed from their own key.
  const off = { ...p, steps: p.steps.map((s) => ({ ...s, disabled: s.id === "b" })), edges: [...p.edges, { from: "b", output: "done", to: "c" }] };
  const passed = bypasses(off, boxes(off));
  expect(passed.length).toBeGreaterThan(0);
  expect(routeKey(boxes(off), passed)).not.toBe(routeKey(boxes(p), bypasses(p, boxes(p))));
  expect(routeKey(all, p.edges.slice(1))).not.toBe(routeKey(all, p.edges));
});

it("leaves the canvas room beside the inspector", () => {
  expect(inspectorWidth(null, 1400, 200)).toBe(INSPECTOR.usual);
  expect(inspectorWidth(null, 700, 56)).toBe(280);
  expect(inspectorWidth(700, 1000, 56)).toBe(624);
  expect(inspectorWidth(10, 1400, 0)).toBe(INSPECTOR.min);
});

describe("boxes that stand for a list (B19)", () => {
  it("keeps what's typed on the way to a value", () => {
    let v = [60, 600];
    for (const typed of ["60,", "60, ", "", "5", "5, 1"]) {
      v = readDelays(typed).value;
      expect(shownText(typed, v, readDelays, writeDelays)).toBe(typed);
    }
    expect(v).toEqual([5, 1]);
    expect(shownText("5, 1", [30], readDelays, writeDelays)).toBe("30");
    expect(shownText("a, ", readChoices("a, ").value, readChoices, writeChoices)).toBe("a, ");
  });
  it("says what it left out", () => {
    expect(readDelays("60, soon, 1.5, -3")).toEqual({ value: [60], problem: "Left out, not a whole number of seconds: soon, 1.5, -3." });
  });
});

describe("rows of fields (B18)", () => {
  it("keeps a row whose name is another's, or empty, on the way to a new name", () => {
    const rows = shownRows(null, { url: "html_url", title: "name" });
    for (const name of ["", "u", "url", "url2"]) {
      const next = rows.map((r, i) => (i === 1 ? { ...r, name } : r));
      const shown = shownRows(next, valueOf(next));
      expect(shown).toBe(next);
      expect(shown[1]!.value).toBe("name");
      expect(rowsProblem(shown) === null).toBe(name === "u" || name === "url2");
    }
  });
  it("follows the draft when it changes from outside (undo)", () => {
    const rows = shownRows(null, { a: "1" });
    expect(shownRows(rows, { b: "2" }).map((r) => [r.name, r.value])).toEqual([["b", "2"]]);
  });
  it("names a new row as no other", () => {
    expect(freshName(shownRows(null, { field_2: "x" }))).toBe("field_3");
  });
});

it("shows only the newest answer (B30)", async () => {
  const shown: string[] = [];
  const q = latest<string>();
  let old!: (v: string) => void;
  const first = q.ask(new Promise((r) => (old = r)), (v) => shown.push(v));
  await q.ask(Promise.resolve("new"), (v) => shown.push(v));
  old("old");
  await first;
  const dropped = q.ask(Promise.resolve("late"), (v) => shown.push(v));
  q.drop();
  await dropped;
  expect(shown).toEqual(["new"]);
});
