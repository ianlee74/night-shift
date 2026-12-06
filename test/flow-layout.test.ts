import { describe, expect, it } from "vitest";
import { layoutFlow, ortho, type Pipeline, type Worker } from "../src/renderer/pages/pipeline/model.js";

/** The Flow drawing's layout: cards in four columns, a port per route, right-angled wires. */

const worker = (id: string, role: Worker["role"], accepts: string[] = []): Worker => ({ id, name: id, role, module: `${role}-mod`, enabled: true, automation: true, accepts: accepts.map((type) => ({ type })), grants: [{ connector: "gh" }], intervalSec: 900 });
const pipeline = (id: string, routes: Pipeline["routes"], triage = "tri"): Pipeline => ({ id, intake: [{ connector: "gh" }], triage, routes });
const ws = [worker("tri", "triage"), worker("code", "builder", ["bug"]), worker("docs", "builder", ["docs"]), worker("pr", "outlet", ["pull-request"]), worker("file", "outlet"), worker("watch", "monitor")];
const cs = [{ id: "gh", name: "GitHub", type: "github" }];

describe("ortho", () => {
  it("draws a straight line when the ends are level, else one right-angled step with rounded corners", () => {
    expect(ortho(0, 10, 100, 10, 50)).toBe("M0 10H100");
    expect(ortho(0, 10, 100, 60, 50)).toBe("M0 10H44Q50 10 50 16V54Q50 60 56 60H100");
    expect(ortho(0, 60, 100, 10, 50)).toBe("M0 60H44Q50 60 50 54V16Q50 10 56 10H100");
    // A small step keeps its corners inside the step.
    expect(ortho(0, 10, 100, 14, 50)).toBe("M0 10H48Q50 10 50 12V12Q50 14 52 14H100");
  });
});

describe("layoutFlow", () => {
  const p = pipeline("p", [
    { type: "bug", builder: "code", outlet: "pr", monitor: "watch" },
    { type: "docs", builder: "docs", outlet: "file" },
    { type: "chore", builder: "code", outlet: "pr", monitor: "watch" },
  ]);

  it("puts workers in four columns and gives each route its own port on the triage card", () => {
    const l = layoutFlow([p], ws, cs, { edit: true });
    expect(l.columns.map((c) => c.label)).toEqual(["Triage", "Builders", "Outlets", "Monitors"]);
    const x = (key: string) => l.cards.find((c) => c.key === key)!.x;
    expect(x("triage:tri")).toBeLessThan(x("builder:code"));
    expect(x("builder:code")).toBeLessThan(x("outlet:pr"));
    expect(x("outlet:pr")).toBeLessThan(x("monitor:watch"));
    const tri = l.cards.find((c) => c.key === "triage:tri")!;
    expect(tri.uses).toBe("← GitHub");
    expect(tri.rows.map((r) => (r.kind === "port" ? r.label : r.kind))).toEqual(["bug", "docs", "chore", "add"]);
    const ys = tri.rows.flatMap((r) => (r.kind === "port" ? [r.y] : []));
    expect(new Set(ys).size).toBe(3);
    for (const y of ys) expect(y).toBeGreaterThan(tri.y), expect(y).toBeLessThan(tri.y + tri.h);
    // No connector cards, and no card overlaps another in its column.
    expect(l.cards.every((c) => ["triage", "builder", "outlet", "monitor"].includes(c.role))).toBe(true);
    for (const a of l.cards) for (const b of l.cards) if (a !== b && a.x === b.x) expect(a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
  });

  it("draws one right-angled wire per connection, each route's from its own port", () => {
    const l = layoutFlow([p], ws, cs);
    const routes = l.wires.filter((w) => w.kind === "route");
    expect(routes.map((w) => w.port)).toEqual(["p#0", "p#1", "p#2"]);
    // code → pr and pr → watch are shared by two routes and drawn once.
    expect(l.wires.filter((w) => w.kind === "deliver").map((w) => `${w.from}>${w.to}`)).toEqual(["builder:code>outlet:pr", "builder:docs>outlet:file"]);
    expect(l.wires.filter((w) => w.kind === "follow")).toHaveLength(1);
    for (const w of l.wires) expect(w.d).toMatch(/^M[\d.]+ [\d.]+H[\d.]+(Q[\d. ]+V[\d.]+Q[\d. ]+H[\d.]+)?$/);
    expect(l.wires.every((w) => !w.implied)).toBe(true);
    // Each wire starts at its port's height.
    const tri = l.cards.find((c) => c.key === "triage:tri")!;
    for (const w of routes) {
      const port = tri.rows.find((r) => r.kind === "port" && r.key === w.port) as { y: number };
      expect(w.d.startsWith(`M${tri.x + tri.w} ${port.y}H`)).toBe(true);
    }
  });

  it("marks what no route names as matched by what workers accept, and flags a missing worker", () => {
    const loose = layoutFlow([pipeline("q", [])], ws, cs);
    expect(loose.wires.filter((w) => w.kind === "route").map((w) => [w.to, w.implied])).toEqual([
      ["builder:code", true],
      ["builder:docs", true],
    ]);
    const gone = layoutFlow([pipeline("r", [{ type: "bug", builder: "nope" }])], ws, cs);
    expect(gone.cards.find((c) => c.key === "builder:nope")).toMatchObject({ missing: true });
  });

  it("shows every worker once when all pipelines share the drawing, naming each pipeline on its triage card", () => {
    const l = layoutFlow([p, pipeline("q", [{ type: "bug", builder: "code" }])], ws, cs, { all: true });
    expect(l.cards.map((c) => c.key).sort()).toEqual(["builder:code", "builder:docs", "monitor:watch", "outlet:file", "outlet:pr", "triage:tri"]);
    const tri = l.cards.find((c) => c.key === "triage:tri")!;
    expect(tri.rows.filter((r) => r.kind === "group").map((r) => r.pipeline)).toEqual(["p", "q"]);
    expect(tri.pipelines).toEqual(["p", "q"]);
  });
});
