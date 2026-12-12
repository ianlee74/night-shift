import type { Sample } from "../../src/core/samples.js";
import { W, heightOf, portY, routeEdges, type Placed } from "../../src/renderer/pages/pipeline/geometry.js";
import { ERROR, NEEDS_YOU, STEP_KINDS, outputsOf } from "../../src/renderer/pages/pipeline/types.js";
import { esc } from "./html.js";

/** A sample's pipeline drawn as a static SVG, with the app editor's geometry. */

interface Edge {
  from: string;
  to: string;
  output?: string;
}

export interface Box extends Placed {
  name: string;
  sub: string;
  cls: "d-trigger" | "d-ai" | "d-ask" | "d-step";
  glyph: string;
}

const pipelineOf = (s: Sample) => (s.doc.pipelines[0] ?? {}) as { triggers?: any[]; steps?: any[]; edges?: Edge[] };

export const trunc = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);

const kindOf = (k: string) => STEP_KINDS.find((x) => x.kind === k);

/** A plain description of what a box is, with no ${...} placeholders. */
export function subOf(t: any, trigger: boolean): string {
  if (trigger) return t.connector ? "Trigger" : "Schedule";
  switch (t.kind) {
    case "decision":
      return `Decide · ${t.method === "ai" ? "AI" : t.method === "rule" ? "rule" : t.method === "code" ? "code" : "AI Decision Maker"}`;
    case "build":
      return "AI Work";
    case "action":
      return t.function ? `Action · ${t.function}` : "Action";
    default:
      return kindOf(t.kind)?.label ?? String(t.kind ?? "Step");
  }
}

/** The boxes: triggers then steps, at their x/y or the app's default positions, with the outputs shown. */
export function boxesOf(s: Sample): Box[] {
  const p = pipelineOf(s);
  const edges = p.edges ?? [];
  const used = (id: string, o: string) => edges.some((e) => e.from === id && e.output === o);
  const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  const triggers = (p.triggers ?? []).map((t, i): Box => ({
    id: String(t.id),
    trigger: true,
    x: num(t.x, 0),
    y: num(t.y, i * 120),
    outs: [""],
    name: String(t.name ?? t.id),
    sub: subOf(t, true),
    cls: "d-trigger",
    glyph: "↯",
  }));
  const steps = (p.steps ?? []).map((t, i): Box => {
    const outs = outputsOf(t).filter((o) => (o !== ERROR && o !== NEEDS_YOU) || used(String(t.id), o));
    const ai = t.kind === "build" || (t.kind === "decision" && t.method !== "rule" && t.method !== "code");
    return {
      id: String(t.id),
      trigger: false,
      x: num(t.x, 240 + (i % 4) * 240),
      y: num(t.y, Math.floor(i / 4) * 160),
      outs,
      name: String(t.name ?? t.id),
      sub: subOf(t, false),
      cls: t.kind === "ask" ? "d-ask" : ai ? "d-ai" : "d-step",
      glyph: kindOf(t.kind)?.glyph ?? "•",
    };
  });
  return [...triggers, ...steps];
}

/** The wiring as text, for the diagram's description. */
export function describe(s: Sample): string {
  const boxes = boxesOf(s);
  const name = new Map(boxes.map((b) => [b.id, b.name]));
  const edges = (pipelineOf(s).edges ?? []).filter((e) => name.has(e.from) && name.has(e.to));
  return edges.map((e) => `${name.get(e.from)}${e.output ? `: ${e.output}` : ""} → ${name.get(e.to)}.`).join(" ");
}

const n1 = (n: number) => String(Math.round(n * 10) / 10);

export function pipelineDiagram(s: Sample): string {
  const boxes = boxesOf(s);
  const edges = (pipelineOf(s).edges ?? []) as Edge[];
  const routes = routeEdges(boxes, edges);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const grow = (x: number, y: number) => {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  };
  for (const b of boxes) {
    grow(b.x, b.y);
    grow(b.x + W, b.y + heightOf(b.outs.length));
  }
  for (const r of routes) for (const c of r.curves) for (const [x, y] of c) grow(x, y);
  if (!boxes.length) [x0, y0, x1, y1] = [0, 0, W, 60];
  const PAD = 20;
  const vx = x0 - PAD;
  const vy = y0 - PAD;
  const vw = x1 - x0 + PAD * 2;
  const vh = y1 - y0 + PAD * 2;
  const minW = Math.min(640, Math.round(vw * 0.6));
  const uid = esc(s.id);

  const defs = `<defs><marker id="d-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="d-arrow" d="M0 0 L10 5 L0 10 z"/></marker>${boxes
    .map((b) => `<clipPath id="d-clip-${boxes.indexOf(b)}"><rect x="${b.x}" y="${b.y}" width="${W}" height="${heightOf(b.outs.length)}" rx="8"/></clipPath>`)
    .join("")}</defs>`;

  const wires = routes
    .map((r) => `<path class="d-wire${r.edge.output === ERROR || r.edge.output === NEEDS_YOU ? " bad" : ""}" d="${r.d}" fill="none" marker-end="url(#d-arrow)"/>`)
    .join("");

  const drawn = boxes
    .map((b, i) => {
      const h = heightOf(b.outs.length);
      const ports = b.outs
        .map((o, j) => {
          const y = portY(b, j);
          const label = o ? `<text class="d-port" x="${b.x + W - 16}" y="${y + 3.5}" text-anchor="end">${esc(trunc(o, 18))}</text>` : "";
          return `${label}<circle class="d-dot" cx="${b.x + W}" cy="${y}" r="4"/>`;
        })
        .join("");
      return `<g class="d-box ${b.cls}"><title>${esc(b.name)}</title><rect class="d-rect" x="${b.x}" y="${b.y}" width="${W}" height="${h}" rx="8"/><g clip-path="url(#d-clip-${i})"><text class="d-name" x="${b.x + 10}" y="${b.y + 13}">${esc(b.glyph)} ${esc(trunc(b.name, 24))}</text><text class="d-sub" x="${b.x + 10}" y="${b.y + 25}">${esc(b.sub)}</text>${ports}</g></g>`;
    })
    .join("");

  return `<div class="diagram" tabindex="0" role="group" aria-label="Pipeline diagram (scrolls sideways)"><svg class="diagram-svg" id="d-${uid}" xmlns="http://www.w3.org/2000/svg" viewBox="${n1(vx)} ${n1(vy)} ${n1(vw)} ${n1(vh)}" style="min-width:${minW}px" role="img" aria-labelledby="d-title d-desc"><title id="d-title">Diagram of the ${esc(s.title)} pipeline</title><desc id="d-desc">${esc(describe(s))}</desc>${defs}${wires}${drawn}</svg></div>`;
}
