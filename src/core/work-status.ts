import type { Engine } from "./engine.js";
import { isTest, type StepOut } from "./engine-common.js";
import type { PipelineConfig, Step } from "./graph.js";
import { fillTemplate } from "./rules.js";
import type { BranchRow } from "./runs.js";
import { cant } from "./step-errors.js";
import { FINAL, scrub, type WorkRow } from "./store.js";
import { safeJson } from "../shared/reference.js";
import type { Link } from "../sdk/index.js";

/**
 * Look up Night Shift's work (`work-status`): what the project's pipelines are doing, have queued and
 * have finished, as the field `work_status`, for a step that answers questions about it. It only reads,
 * and it says what is on the Work page, never what is in the items: titles, links, steps, times and
 * outcomes, but no bodies, prompts, results, questions or costs.
 *
 * Left out: other projects, test items, this pipeline's own items, and those of any other pipeline
 * with this step (the questions people ask a status bot aren't the work they ask about).
 */

/** The field it writes. */
export const WORK_STATUS_FIELD = "work_status";
export const WORK_STATUS_DAYS = 14;

/** The most entries of each list. The counts are of everything. */
const MAX_LIVE = 40;
const MAX_FINISHED = 30;
const MAX_ASKED = 10;
const MAX_STEPS = 15;
const MAX_LEFT = 10;
/** How many of the newest items the words of a question are looked for in. */
const SEARCHED = 2000;
/** The most references or numbers taken from one question. */
const MAX_REFS = 5;

/** Words that say nothing about which item is meant. */
const STOP = new Set(
  "the and for are was were you your how what when where which who why has have had did does doing done can could will would should with from that this there here about any all are not yet still been being its our out get got now today yesterday week month status progress work working item items issue issues task tasks ticket tickets queue queued next finish finished start started please nightshift night shift tell show give much many".split(" "),
);

export type WorkState = "being worked on" | "queued" | "waiting for the owner" | "in progress, waiting" | "done" | "failed" | "cancelled";

export function ago(at: number, now: number): string {
  const min = Math.max(0, Math.round((now - at) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

/** What a question names: issue or pull request references (`#12`, `owner/repo#12`), and numbers that may be one or a work item's id. */
export function refsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:[\w.-]+\/[\w.-]+)?[#!]\d{1,10}\b|(?<![\w#!./:-])\d{1,10}\b(?!%|[\w%:/.-]*\w)/g)) out.add(m[0].toLowerCase().replace(/^[#!]/, ""));
  return [...out].slice(0, MAX_REFS);
}

/** The words of a question worth looking for in titles. */
export function wordsIn(text: string): string[] {
  return [...new Set(text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]{2,}/gu) ?? [])].filter((w) => !STOP.has(w) && !/^\d+$/.test(w)).slice(0, 20);
}

/** Built-in function `work-status`. */
export function workStatusStep(e: Engine, w: WorkRow, step: Step, sr: number): StepOut {
  const project = e.projectOf(w.pipeline);
  if (!project) throw cant("This pipeline has no project, so there's no work to look up");
  const inp = (step.input ?? {}) as { about?: unknown; days?: unknown };
  const about = typeof inp.about === "string" ? fillTemplate(inp.about, e.env(w).path).trim().slice(0, 4000) : "";
  const days = typeof inp.days === "number" && inp.days > 0 ? Math.min(inp.days, 365) : WORK_STATUS_DAYS;
  e.runs.noteInput(sr, { lookup: { project: project.id, days, ...(about ? { about } : {}) } });
  const status = scrub(workStatus(e, { project, about, days, except: w.pipeline })) as ReturnType<typeof workStatus>;
  return { kind: "output", output: "done", fields: { [WORK_STATUS_FIELD]: status }, result: status };
}

export function workStatus(e: Engine, o: { project: { id: string; name: string }; about?: string; days?: number; except?: string }) {
  const s = e.store;
  const now = e.clock();
  const days = o.days ?? WORK_STATUS_DAYS;
  const since = now - days * 86_400_000;
  const asksItself = (p: PipelineConfig) => p.id === o.except || p.steps.some((x) => x.function === "work-status");
  const pipelines = s.listConfig("pipeline").filter((p) => p.project === o.project.id && !asksItself(p));
  const byId = new Map(pipelines.map((p) => [p.id, p]));
  const ids = pipelines.map((p) => p.id);
  const unstarted = s.unstarted();

  const stateOf = (w: WorkRow, live: BranchRow[]): WorkState => {
    if (FINAL.has(w.stage)) return w.stage as WorkState;
    if (live.some((b) => b.status === "running")) return "being worked on";
    if (w.stage === "needs_you") return "waiting for the owner";
    // Taken in, with nothing run yet; or its turn hasn't come under Most items at once.
    if (unstarted.has(w.id)) return "queued";
    return "in progress, waiting";
  };
  const stepName = (w: WorkRow, id: string) => e.graphOf(w)?.steps.find((x) => x.id === id)?.name ?? id;
  const describe = (w: WorkRow) => {
    const live = FINAL.has(w.stage) ? [] : e.runs.liveBranches(w.id);
    const at = [...new Set(live.map((b) => stepName(w, b.step)))];
    const why = w.stage === "failed" ? (w.reason ?? w.outcome) : live.find((b) => b.reason && b.status !== "running")?.reason;
    const made = ((safeJson(w.links) as Link[] | undefined) ?? []).filter((l) => l.made && !l.undone).map((l) => ({ what: l.title ?? l.role ?? l.ref, ref: l.ref, ...(l.url ? { url: l.url } : {}) }));
    return {
      id: w.id,
      title: w.title.slice(0, 200),
      state: stateOf(w, live),
      pipeline: byId.get(w.pipeline)?.name ?? w.pipeline,
      from: w.origin_ref,
      ...(w.origin_url ? { url: w.origin_url } : {}),
      ...(at.length ? { step: at.join(", ") } : {}),
      taken_in: ago(w.created_at, now),
      ...(FINAL.has(w.stage) ? { ended: ago(w.stage_since, now) } : {}),
      ...(why ? { why: why.slice(0, 300) } : {}),
      ...(made.length ? { made: made.slice(0, 10) } : {}),
    };
  };

  const all = s.listWork({ pipelines: ids, active: true, limit: 5000 }).filter((w) => !isTest(w));
  const active = all.map((w) => ({ w, state: stateOf(w, e.runs.liveBranches(w.id)) }));
  const list = (state: WorkState) => active.filter((x) => x.state === state).slice(0, MAX_LIVE).map((x) => describe(x.w));
  const count = (state: WorkState) => active.filter((x) => x.state === state).length;
  const ended = s.endedSince(ids, since);

  return {
    project: o.project.name,
    ...(e.paused ? { paused: "Night Shift is paused: nothing new starts until it is resumed." } : {}),
    counts: {
      being_worked_on: count("being worked on"),
      queued: count("queued"),
      in_progress_waiting: count("in progress, waiting"),
      waiting_for_the_owner: count("waiting for the owner"),
      [`done_in_the_last_${days}_days`]: ended.filter((w) => w.stage === "done").length,
      [`failed_in_the_last_${days}_days`]: ended.filter((w) => w.stage === "failed").length,
      [`cancelled_in_the_last_${days}_days`]: ended.filter((w) => w.stage === "cancelled").length,
    },
    ...(o.about ? { asked_about: matching(e, ids, o.about).map((w) => ({ ...describe(w), steps: stepsOf(e, w, now, stepName) })) } : {}),
    being_worked_on: list("being worked on"),
    queued: list("queued"),
    in_progress_waiting: list("in progress, waiting"),
    waiting_for_the_owner: list("waiting for the owner"),
    recently_ended: ended.slice(0, MAX_FINISHED).map(describe),
    pipelines: pipelines.map((p) => {
      const left = e.intake.leftAt(p);
      return {
        name: p.name,
        state: !p.running ? "stopped" : e.onHold(p) ? "paused" : "running",
        ...(p.maxItems ? { most_items_at_once: p.maxItems } : {}),
        // Found at the source, and not taken in yet because the pipeline is full.
        ...(left.length ? { not_taken_in_yet: left.slice(0, MAX_LEFT).map((i) => ({ title: i.title.slice(0, 200), from: i.ref, ...(i.url ? { url: i.url } : {}) })), not_taken_in_yet_count: left.length } : {}),
      };
    }),
  };
}

/** The items a question seems to be about: those it names by reference or id, then those whose title has most of its words. */
function matching(e: Engine, pipelines: string[], about: string): WorkRow[] {
  const found = new Map<number, WorkRow>();
  const add = (w: WorkRow | undefined) => void (w && !isTest(w) && pipelines.includes(w.pipeline) && found.set(w.id, w));
  for (const ref of refsIn(about)) {
    if (/^\d+$/.test(ref)) add(e.store.work(Number(ref)));
    for (const w of e.store.listWork({ pipelines, ref, limit: 5 })) add(w);
  }
  const words = wordsIn(about);
  if (words.length && found.size < MAX_ASKED) {
    const scored = e.store
      .listWork({ pipelines, limit: SEARCHED })
      .map((w) => ({ w, n: words.filter((x) => w.title.toLowerCase().includes(x)).length }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n || b.w.id - a.w.id);
    for (const x of scored) {
      if (found.size >= MAX_ASKED) break;
      add(x.w);
    }
  }
  return [...found.values()].slice(0, MAX_ASKED);
}

/** An item's latest steps, oldest first: what ran, how it ended and when. */
function stepsOf(e: Engine, w: WorkRow, now: number, name: (w: WorkRow, id: string) => string) {
  return e.runs
    .stepRuns(w.id)
    .slice(-MAX_STEPS)
    .map((r) => ({ step: name(w, r.step), status: r.status, ...(r.output ? { took: r.output } : {}), when: ago(r.ended_at ?? r.started_at, now) }));
}
