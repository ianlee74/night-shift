import type { Sample } from "../../src/core/samples.js";
import { W, heightOf, portY } from "../../src/renderer/pages/pipeline/geometry.js";
import { diagramOf, describeDiagram, subOf, trunc, type Box } from "../../src/renderer/pages/pipeline/diagram-model.js";
import { ERROR, NEEDS_YOU } from "../../src/renderer/pages/pipeline/types.js";
import { esc } from "./html.js";

/** A sample's pipeline drawn as a static SVG, with the app editor's geometry (the model is shared with the app). */

export { subOf, trunc, type Box };

const pipelineOf = (s: Sample) => (s.doc.pipelines[0] ?? {}) as { triggers?: any[]; steps?: any[]; edges?: { from: string; to: string; output?: string }[] };

/** The model of a sample's first pipeline: stored positions, with a plain grid where there are none. */
const modelOf = (s: Sample) => diagramOf(pipelineOf(s), { arrange: "stored" });

/** The boxes: triggers then steps, at their x/y or the grid's default positions, with the outputs shown. */
export function boxesOf(s: Sample): Box[] {
  return modelOf(s).boxes;
}

/** The wiring as text, for the diagram's description. */
export function describe(s: Sample): string {
  return describeDiagram(modelOf(s));
}

const n1 = (n: number) => String(Math.round(n * 10) / 10);

export function pipelineDiagram(s: Sample): string {
  const { boxes, routes, view } = modelOf(s);
  const vx = view.x;
  const vy = view.y;
  const vw = view.w;
  const vh = view.h;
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
