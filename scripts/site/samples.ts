import { SAMPLES, type Sample } from "../../src/core/samples.js";
import { SAMPLE_TEAMS, TEAM_LABEL, type SampleTeam } from "../../src/shared/samples.js";
import { pipelineDiagram } from "./diagram.js";
import { esc, type Page } from "./html.js";

/** The sample gallery and one page per sample, from the same files the app's "Start from a sample" reads. */

interface Node {
  id: string;
  name: string;
  kind: string;
  x: number;
  y: number;
}

const pipelineOf = (s: Sample) => s.doc.pipelines[0] as { triggers?: any[]; steps?: any[]; edges?: { from: string; to: string }[] };

export function nodesOf(s: Sample): Node[] {
  const p = pipelineOf(s);
  const n = (t: any, kind: string): Node => ({ id: String(t.id), name: String(t.name ?? t.id), kind: t.kind === "ask" ? "ask" : kind, x: Number(t.x) || 0, y: Number(t.y) || 0 });
  return [...(p.triggers ?? []).map((t) => n(t, "trigger")), ...(p.steps ?? []).map((t) => n(t, t.kind === "build" || (t.kind === "decision" && t.method === "ai") ? "ai" : "step"))];
}

/** The step names in the order a reader meets them (left to right, then top to bottom). */
export const stepList = (s: Sample): Node[] => [...nodesOf(s)].sort((a, b) => a.x - b.x || a.y - b.y);

const KIND_LABEL: Record<string, string> = { trigger: "Trigger", ai: "Uses AI", ask: "Asks you", step: "No AI" };

/** A small picture of the pipeline from the x/y of its nodes and its edges. Decorative. */
export function miniGraph(s: Sample): string {
  const nodes = nodesOf(s);
  const edges = pipelineOf(s).edges ?? [];
  const xs = nodes.map((n) => n.x);
  const ys = nodes.map((n) => n.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const w = Math.max(...xs) - minX || 1;
  const h = Math.max(...ys) - minY || 1;
  const W = 260;
  const H = 70;
  const px = (n: Node) => (w === 1 && xs.length === 1 ? W / 2 : 14 + ((n.x - minX) / w) * (W - 28));
  const py = (n: Node) => (h === 1 ? H / 2 : 12 + ((n.y - minY) / h) * (H - 24));
  const at = new Map(nodes.map((n) => [n.id, n]));
  const lines = edges
    .map((e) => {
      const a = at.get(e.from);
      const b = at.get(e.to);
      return a && b ? `<line x1="${px(a).toFixed(1)}" y1="${py(a).toFixed(1)}" x2="${px(b).toFixed(1)}" y2="${py(b).toFixed(1)}"/>` : "";
    })
    .join("");
  const dots = nodes.map((n) => `<circle class="n-${n.kind}" cx="${px(n).toFixed(1)}" cy="${py(n).toFixed(1)}" r="5"/>`).join("");
  return `<svg class="mini" viewBox="0 0 ${W} ${H}" aria-hidden="true" focusable="false"><g class="mini-lines">${lines}</g>${dots}</svg>`;
}

const teamOf = (s: Sample): string => (s.advanced ? "Advanced" : TEAM_LABEL[s.team]);

/** One sample's card. `from` is the folder of the page it is on: "" for Home, "samples/" for the gallery. */
export function sampleCard(s: Sample, from: "" | "samples/"): string {
  const href = `${from === "" ? "samples/" : ""}${s.id}.html`;
  const asks = s.inputs.filter((i) => !i.optional).map((i) => i.label);
  return `<article class="scard" data-team="${s.advanced ? "advanced" : s.team}"><div class="team">${esc(teamOf(s))}</div><h3><a href="${href}">${esc(s.title)}</a></h3><p>${esc(s.description)}</p>${miniGraph(s)}<div class="needs">${s.needs.length ? s.needs.map((n) => `<span>${esc(n)}</span>`).join("") : "<span>Nothing else</span>"}</div>${asks.length ? `<p class="asksfor">Asks for: ${esc(asks.join(", "))}</p>` : ""}<a class="more" href="${href}">View pipeline<span class="sr"> for ${esc(s.title)}</span></a></article>`;
}

/** The samples grouped as the app shows them: by team in SAMPLE_TEAMS order, advanced last. */
export function grouped(samples: Sample[] = SAMPLES): { key: string; label: string; samples: Sample[] }[] {
  const out = SAMPLE_TEAMS.map((t: SampleTeam) => ({ key: t, label: TEAM_LABEL[t], samples: samples.filter((s) => s.team === t && !s.advanced) }));
  out.push({ key: "advanced", label: "Advanced", samples: samples.filter((s) => s.advanced) } as any);
  return out.filter((g) => g.samples.length);
}

export function samplePages(samples: Sample[] = SAMPLES): { pages: Page[]; files: { file: string; text: string }[] } {
  const pages: Page[] = [];
  const files = samples.map((s) => ({ file: `samples/${s.id}.yaml`, text: s.yaml }));
  pages.push({
    file: "samples/index.html",
    nav: "samples",
    title: "Sample pipelines | Night Shift",
    description: "Ready-made Night Shift pipelines for support, operations and development teams. Start from one in the app, or download its file.",
    main: `<div class="wrap"><h1>Sample pipelines</h1><p class="lead">Every sample is an ordinary pipeline file. In Night Shift, go to Pipelines → New pipeline → Start from a sample. Each arrives stopped. Folder organizer moves clear matches automatically and asks about uncertain files, and the SDLC set runs issues through to merged pull requests on its own, held by labels; the other samples ask before actions.</p>${grouped(samples)
      .map((g) => `<section aria-labelledby="g-${g.key}"><h2 id="g-${g.key}">${esc(g.label)}</h2><div class="cards">${g.samples.map((s) => sampleCard(s, "samples/")).join("")}</div></section>`)
      .join("")}</div>`,
  });
  for (const s of samples) {
    const steps = stepList(s);
    pages.push({
      file: `samples/${s.id}.html`,
      nav: "samples",
      title: `${s.title} | Night Shift sample`,
      description: s.description,
      main: `<div class="wrap sample"><p><a href="index.html">← All samples</a></p><div class="team">${esc(teamOf(s))}</div><h1>${esc(s.title)}</h1><p class="lead">${esc(s.description)}</p>
<h2 id="pipeline">The pipeline</h2>${pipelineDiagram(s)}
<div class="two"><div><h2>What it needs</h2><ul>${(s.needs.length ? s.needs : ["Nothing else"]).map((n) => `<li>${esc(n)}</li>`).join("")}</ul>
${s.inputs.length ? `<h2>It asks you for</h2><dl>${s.inputs.map((i) => `<dt>${esc(i.label)}</dt><dd>${esc(i.help)}</dd>`).join("")}</dl>` : ""}</div>
<div><h2>The steps</h2><ol>${steps.map((n) => `<li>${esc(n.name)} <span class="kindtag">${KIND_LABEL[n.kind]}</span></li>`).join("")}</ol></div></div>
<h2>Use it</h2><p>In Night Shift, Pipelines → New pipeline → Start from a sample → ${esc(s.title)}. It arrives stopped, so you can try a test item first. Or <a href="${s.id}.yaml" download>download the file</a>.</p>
<details class="file"><summary>View the file (${esc(s.id)}.yaml)</summary><p><a href="${s.id}.yaml" download>Download it</a></p><pre tabindex="0"><code>${esc(s.yaml)}</code></pre></details></div>`,
    });
  }
  return { pages, files };
}
