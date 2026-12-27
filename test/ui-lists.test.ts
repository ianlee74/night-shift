import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { rove } from "../src/renderer/roving.js";
import { BEYOND, DRAW_ALL, linesOf, offsets, pieces, stretch, type Piece } from "../src/renderer/pages/work/windowing.js";
import type { WorkItem } from "../src/renderer/pages/work/types.js";

const item = (id: number, ref?: string): WorkItem => ({ id, ref: ref ? { label: ref, full: ref } : null, pipeline: "p", stage: "done", title: `Item ${id}`, type: null, target: null, reason: null, running: false, updatedAt: 0, createdAt: 0, stageSince: 0 }) as WorkItem;
const drawn = (ps: Piece[]) => ps.flatMap((p) => ("line" in p ? [p.line] : []));
const blank = (ps: Piece[]) => ps.reduce((x, p) => x + ("px" in p ? p.px : 0), 0);

beforeAll(() => void vi.stubGlobal("window", { innerHeight: 900 }));
afterAll(() => void vi.unstubAllGlobals());

describe("Work's long lists", () => {
  const at = offsets(2000, () => 34);

  it("draw the rows on screen and some either side, and keep the list's height", () => {
    const ps = pieces(at, stretch(34_000, 34_900), []);
    expect(drawn(ps)[0]).toBeLessThanOrEqual(1000 - Math.floor(BEYOND / 34));
    expect(drawn(ps).at(-1)).toBeGreaterThanOrEqual(1026 + Math.floor(BEYOND / 34));
    expect(drawn(ps).length).toBeLessThan(90);
    expect(blank(ps) + drawn(ps).length * 34).toBe(68_000);
  });
  it("draw the row the keyboard is on wherever it is, in its place", () => {
    const ps = pieces(at, stretch(34_000, 34_900), [3]);
    expect(ps.slice(0, 3)).toEqual([{ px: 3 * 34, next: 3 }, { line: 3 }, { px: at[drawn(ps)[1]!]! - at[4]!, next: drawn(ps)[1] }]);
    expect(blank(ps) + drawn(ps).length * 34).toBe(68_000);
  });
  it("draw nothing again until half the spare rows are used up", () => {
    const now = stretch(34_000, 34_900);
    expect(stretch(34_000 + BEYOND / 2, 34_900 + BEYOND / 2, now)).toBe(now);
    expect(stretch(34_000 - BEYOND / 2, 34_900 - BEYOND / 2, now)).toBe(now);
    expect(stretch(34_000 + BEYOND, 34_900 + BEYOND, now)).not.toBe(now);
    expect(stretch(0, 900, stretch(0, 900)).from).toBe(0);
  });
  it("draw a short list whole", () => {
    const ps = pieces(offsets(DRAW_ALL, () => 34), stretch(0, 100), []);
    expect(drawn(ps)).toHaveLength(DRAW_ALL);
    expect(blank(ps)).toBe(0);
  });
  it("put a heading before each group of the same reference, whatever its case", () => {
    const lines = linesOf([item(1, "a/b#1"), item(4, "A/B#1"), item(3), item(2, "a/b#2")], true);
    expect(lines.map((l) => ("head" in l ? `${l.head} x${l.members.length}` : l.item.id))).toEqual(["a/b#1 x2", 1, 4, 3, "a/b#2 x1", 2]);
    expect(linesOf([item(1, "a/b#1")], false)).toHaveLength(1);
  });

  const table = async (n: number, current: number) => {
    const FILE: string = "../src/renderer/pages/work/LedgerTable.tsx";
    const { LedgerTable } = (await import(FILE)) as { LedgerTable: never };
    const rows = Array.from({ length: n }, (_, i) => item(n - i));
    return renderToStaticMarkup(createElement(LedgerTable, { rows, byRef: false, cols: { ref: true, step: false, runTime: false }, hasExtra: false, extras: new Map(), names: new Map(), needIds: new Set(), now: 0, selected: null, current, onOpen() {}, onCursor() {} } as never));
  };
  it("say how many rows there are and which ones are there", async () => {
    const html = await table(2000, 5);
    expect(html.match(/data-line="item"/g)!.length).toBeLessThan(70);
    expect(html).toContain('aria-rowcount="2001"');
    // The header is row 1, so the newest item is row 2.
    expect(html).toMatch(/aria-rowindex="2"[^>]*data-testid="work-row-2000"/);
    // The keyboard's row is far down, and is still the list's one tab stop.
    expect(html).toMatch(/aria-rowindex="1997"[^>]*data-testid="work-row-5"/);
    expect(html.match(/tabindex="0"/gi)).toHaveLength(1);
  });
  it("leave a short list's markup alone", async () => {
    const html = await table(30, 30);
    expect(html.match(/data-line="item"/g)).toHaveLength(30);
    expect(html).not.toMatch(/aria-row|wk-blank|wk-widest/);
  });
});

describe("New pipeline's list of samples", () => {
  const sample = (id: string, team: string, group?: string) => ({ id, title: id, description: "", needs: [], inputs: [], codeHost: [], team, group, yaml: "", version: 1 });
  const samples = [sample("one", "everyone"), sample("two", "everyone", "set"), sample("three", "everyone", "set")];
  const html = async (picked: unknown) => {
    const FILE: string = "../src/renderer/pages/pipeline/SampleChooser.tsx";
    const { SampleChooser } = (await import(FILE)) as { SampleChooser: never };
    return renderToStaticMarkup(createElement(SampleChooser, { samples, groups: [{ id: "set", title: "Set", description: "", guide: "", members: ["two", "three"] }], cart: [], onToggle() {}, picked, onPick() {} } as never));
  };
  const stops = (h: string) => [...h.matchAll(/<button role="option"[^>]*tabindex="0"[^>]*data-testid="([^"]+)"/gi)].map((m) => m[1]);

  it("is a list box of named groups, holding only options", async () => {
    const h = await html(null);
    const list = h.slice(h.indexOf('role="listbox"'), h.indexOf("</nav>"));
    expect(list).toMatch(/<section role="group" aria-labelledby="(np-team-\w+)"[^>]*><h4 id="\1" role="presentation">/);
    expect(list.match(/role="option"/g)).toHaveLength(4);
    expect(list).not.toMatch(/<div(?! role="presentation")/);
  });
  it("is one tab stop: the one picked, or the first", async () => {
    expect(stops(await html(null))).toEqual(["example-one"]);
    expect(stops(await html({ sample: "three" }))).toEqual(["example-three"]);
    expect(stops(await html({ group: "set" }))).toEqual(["group-set"]);
    expect(stops(await html({ sample: "gone" }))).toEqual(["example-one"]);
  });
  it("moves with the arrow keys, Home and End, and leaves Tab alone", () => {
    const options = [0, 1, 2].map((i) => ({ focus: () => void (now = i) }));
    let now = 0;
    vi.stubGlobal("document", { get activeElement() { return options[now]; } });
    const press = (key: string) => {
      const e = { key, currentTarget: { querySelectorAll: () => options }, preventDefault: vi.fn() };
      rove(e as never, "option");
      return e.preventDefault.mock.calls.length;
    };
    expect([press("ArrowDown"), now]).toEqual([1, 1]);
    expect([press("End"), now]).toEqual([1, 2]);
    expect([press("ArrowUp"), now]).toEqual([1, 1]);
    expect([press("Home"), now]).toEqual([1, 0]);
    expect([press("Tab"), now]).toEqual([0, 0]);
  });
});
