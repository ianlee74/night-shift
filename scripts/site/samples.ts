import { SAMPLE_GROUPS, SAMPLES, type Sample } from "../../src/core/samples.js";
import { parse } from "../../src/shared/markdown.js";
import { SAMPLE_DIAGRAMS } from "../../src/shared/sample-diagrams.js";
import { SAMPLE_TEAMS, TEAM_LABEL, type SampleGroup, type SampleTeam } from "../../src/shared/samples.js";
import { pipelineDiagram } from "./diagram.js";
import { esc, type Page } from "./html.js";
import { renderBlocks } from "./markdown-html.js";

/** The sample gallery, a page per sample and a page per group, from the same files the app's "Start from a sample" reads. */

interface Node {
  id: string;
  name: string;
  description: string;
  kind: string;
  x: number;
  y: number;
}

const pipelineOf = (s: Sample) => s.doc.pipelines[0] as { triggers?: any[]; steps?: any[]; edges?: { from: string; to: string }[] };

export function nodesOf(s: Sample): Node[] {
  const p = pipelineOf(s);
  const n = (t: any, kind: string): Node => ({ id: String(t.id), name: String(t.name ?? t.id), description: String(t.description ?? ""), kind: t.kind === "ask" ? "ask" : kind, x: Number(t.x) || 0, y: Number(t.y) || 0 });
  return [...(p.triggers ?? []).map((t) => n(t, "trigger")), ...(p.steps ?? []).map((t) => n(t, t.kind === "build" || (t.kind === "decision" && (t.method === "ai" || t.method === "decider")) ? "ai" : "step"))];
}

/** The step names in the order a reader meets them (left to right, then top to bottom). */
export const stepList = (s: Sample): Node[] => [...nodesOf(s)].sort((a, b) => a.x - b.x || a.y - b.y);

const KIND_LABEL: Record<string, string> = { trigger: "Trigger", ai: "Uses AI", ask: "Asks you", step: "No AI" };

/** What a page of the gallery lists: a sample on its own, or a group standing for its samples. */
export type Entry = { sample: Sample } | { group: SampleGroup; members: Sample[] };

/** The samples in gallery order, with each group once, where its first sample would be. */
export function entries(samples: Sample[] = SAMPLES, groups: SampleGroup[] = SAMPLE_GROUPS): Entry[] {
  const out: Entry[] = [];
  for (const s of samples) {
    const group = groups.find((g) => g.id === s.group);
    if (!group) out.push({ sample: s });
    else if (!out.some((e) => "group" in e && e.group.id === group.id)) out.push({ group, members: samples.filter((x) => x.group === group.id) });
  }
  return out;
}

const teamOf = (s: Sample): string => (s.advanced ? "Advanced" : TEAM_LABEL[s.team]);
/** "A Slack connection" as "Slack connection", to fit on a card. */
const short = (need: string) => need.replace(/^(An?) (.)/, (_, _a, c: string) => c.toUpperCase());

/** One card of the gallery. `from` is the folder of the page it is on: "" for Home, "samples/" for the gallery. */
export function entryCard(e: Entry, from: "" | "samples/"): string {
  const base = from === "" ? "samples/" : "";
  if ("group" in e) {
    const g = e.group;
    const find = [g.title, g.summary, ...e.members.flatMap((s) => [s.title, s.summary])].join(" ").toLowerCase();
    return `<article class="scard sgroup" data-team="${g.team}" data-find="${esc(find)}"><div><h3><a href="${base}${g.id}.html">${esc(g.title)}</a></h3><p>${esc(g.summary)}</p><p class="scard-foot">${e.members.length} pipelines that work together, with a drawing of the whole process</p></div><ul>${e.members.map((s) => `<li><a href="${base}${s.id}.html">${esc(s.title)}</a><span>${esc(s.summary)}</span></li>`).join("")}</ul></article>`;
  }
  const s = e.sample;
  return `<article class="scard" data-team="${s.advanced ? "advanced" : s.team}" data-find="${esc([s.title, s.summary, s.description, ...s.needs].join(" ").toLowerCase())}"><h3><a href="${base}${s.id}.html">${esc(s.title)}</a></h3><p>${esc(s.summary)}</p><p class="scard-foot">Needs: ${esc(s.needs.map(short).join(", ") || "nothing else")}</p></article>`;
}

/** The samples grouped as the app shows them: by team in SAMPLE_TEAMS order, advanced last. */
export function grouped(samples: Sample[] = SAMPLES): { key: string; label: string; samples: Sample[] }[] {
  const out: { key: string; label: string; samples: Sample[] }[] = SAMPLE_TEAMS.map((t: SampleTeam) => ({ key: t, label: TEAM_LABEL[t], samples: samples.filter((s) => s.team === t && !s.advanced) }));
  out.push({ key: "advanced", label: "Advanced", samples: samples.filter((s) => s.advanced) });
  return out.filter((g) => g.samples.length);
}

/** The buttons that show one team's cards. Hidden until site.js runs. */
export const teamFilter = (samples: Sample[] = SAMPLES): string =>
  `<div class="tabs" role="group" data-filter aria-label="Show samples for" hidden>${[{ key: "all", label: "All" }, ...grouped(samples)].map((g, i) => `<button type="button" data-team="${g.key}" aria-pressed="${i === 0}">${esc(g.label)}</button>`).join("")}</div>`;

/** Documentation as HTML: links to the web are followed, and anything else fails the build. */
function docsHtml(id: string, text: string, files: unknown[]): string {
  const link = (href: string) => {
    if (/^(https?:|#)/.test(href)) return href;
    throw new Error(`samples/docs/${id}.md links to "${href}"; use a full web address`);
  };
  return `<div class="sdocs">${renderBlocks(parse(text), { link, pills: SAMPLE_DIAGRAMS[id]?.labels?.(files) })}</div>`;
}

/** The drawing that goes with the documentation of a sample or group, if it has one. */
function figure(id: string, docs: unknown[]): string {
  const d = SAMPLE_DIAGRAMS[id];
  if (!d) return "";
  return `<section class="process" aria-labelledby="process"><div class="process-head"><h2 id="process">${esc(d.title)}</h2><button type="button" class="btn ghost" data-full="process-full" hidden>Full screen</button></div><figure id="process-full"><button type="button" class="btn ghost process-close" data-close>Close</button><div class="process-scroll" tabindex="0" role="group" aria-label="${esc(d.title)} (scrolls sideways)">${d.draw(docs)}</div><figcaption>${esc(d.caption)}</figcaption></figure></section>`;
}

function samplePage(s: Sample, groups: SampleGroup[]): Page {
  const group = groups.find((g) => g.id === s.group);
  return {
    file: `samples/${s.id}.html`,
    nav: "samples",
    title: `${s.title} | Night Shift sample`,
    description: s.description,
    main: `<div class="wrap sample"><p class="crumbs"><a href="index.html">Samples</a> / ${group ? `<a href="${group.id}.html">${esc(group.title)}</a>` : esc(teamOf(s))}</p><h1>${esc(s.title)}</h1><p class="lead">${esc(s.description)}</p>
${group ? `<p class="partof">One of ${group.members.length} pipelines that work together. <a href="${group.id}.html">See the whole process</a></p>` : ""}
${figure(s.id, [s.doc])}
<h2 id="pipeline">The pipeline</h2>${pipelineDiagram(s)}
<details class="more-info"><summary>Every step, explained</summary><ol class="steplist">${stepList(s).map((n) => `<li><b>${esc(n.name)}</b> <span class="kindtag">${KIND_LABEL[n.kind]}</span>${n.description ? `<p>${esc(n.description)}</p>` : ""}</li>`).join("")}</ol></details>
<details class="more-info yaml"><summary>The pipeline file</summary><p><a href="${s.id}.yaml" download>Download ${esc(s.id)}.yaml</a></p><pre tabindex="0"><code>${esc(s.yaml)}</code></pre></details>
<div class="two"><section aria-labelledby="needs"><h2 id="needs">What it needs</h2><ul>${(s.needs.length ? s.needs : ["Nothing else"]).map((n) => `<li>${esc(n)}</li>`).join("")}</ul>
${s.inputs.length ? `<h3>It asks you for</h3><dl>${s.inputs.map((i) => `<dt>${esc(i.label)}${i.default === undefined ? "" : ` <span class="kindtag">starts as ${esc(i.default)}</span>`}</dt><dd>${esc(i.help)}</dd>`).join("")}</dl>` : ""}</section>
<section aria-labelledby="use"><h2 id="use">Use it</h2><ol><li>In Night Shift, go to Pipelines → New pipeline → Start from a sample.</li><li>Choose ${esc(s.title)}, add it to the cart and answer its questions.</li><li>It arrives stopped. Review each step and try a test item, then start it.</li></ol></section></div>
${s.docs ? docsHtml(s.id, s.docs, [s.doc]) : ""}</div>`,
  };
}

function groupPage(g: SampleGroup, samples: Sample[]): Page {
  const members = samples.filter((s) => s.group === g.id);
  return {
    file: `samples/${g.id}.html`,
    nav: "samples",
    title: `${g.title} | Night Shift samples`,
    description: g.description,
    main: `<div class="wrap sample"><p class="crumbs"><a href="index.html">Samples</a> / ${esc(TEAM_LABEL[g.team])}</p><h1>${esc(g.title)}</h1><p class="lead">${esc(g.description)}</p>
<h2 id="pipelines">The pipelines</h2><ol class="members">${members.map((s) => `<li><a href="${s.id}.html">${esc(s.title)}</a><span>${esc(s.summary)}</span></li>`).join("")}</ol>
${figure(g.id, members.map((s) => s.doc))}
${docsHtml(g.id, g.docs ?? g.guide, members.map((s) => s.doc))}</div>`,
  };
}

export function samplePages(samples: Sample[] = SAMPLES, groups: SampleGroup[] = SAMPLE_GROUPS): { pages: Page[]; files: { file: string; text: string }[] } {
  const files = samples.map((s) => ({ file: `samples/${s.id}.yaml`, text: s.yaml }));
  const gallery: Page = {
    file: "samples/index.html",
    nav: "samples",
    title: "Sample pipelines | Night Shift",
    description: "Ready-made Night Shift pipelines for support, operations and development teams. Start from one in the app, or download its file.",
    main: `<div class="wrap gallery"><h1>Sample pipelines</h1><p class="lead">Start from one of these and change it to suit you. In Night Shift, go to Pipelines → New pipeline → Start from a sample. Each one arrives stopped.</p>
<div class="finder" hidden><label class="sr" for="sample-find">Search samples</label><input id="sample-find" type="search" placeholder="Search samples" autocomplete="off">${teamFilter(samples)}</div>
${grouped(samples)
  .map((g) => `<section aria-labelledby="g-${g.key}" data-cards><h2 id="g-${g.key}">${esc(g.label)}</h2><div class="cards">${entries(g.samples, groups).map((e) => entryCard(e, "samples/")).join("")}</div></section>`)
  .join("")}<p class="nomatch" role="status" hidden>No sample matches. Try another word, or choose All.</p></div>`,
  };
  return { pages: [gallery, ...groups.map((g) => groupPage(g, samples)), ...samples.map((s) => samplePage(s, groups))], files };
}
