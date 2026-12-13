import type { AppStatus } from "../shared/protocol.js";
import { dur, table } from "./format.js";

/**
 * The `ns run` display: a snapshot of what the engine reports, the events between two snapshots, a
 * plain-ANSI dashboard drawn from one, and the plain / NDJSON lines for logs. Everything here is pure;
 * run.ts does the polling and the terminal.
 */

export interface OverviewRow {
  id: string;
  name?: string;
  running: boolean;
  paused?: boolean;
  held?: boolean;
  heldBy?: "all" | "project" | "pipeline" | "focus" | null;
  errors?: number;
  inFlight?: number;
  needsYou?: number;
  today?: number;
  avgUsd?: number;
  avgMs?: number;
  finished?: number;
}
export interface WorkRow {
  id: number;
  pipeline: string;
  stage: string;
  title: string;
  steps?: { step: string; status: string }[];
}
export interface NeedRow {
  id: number;
  work_id: number;
  kind: string;
  step?: string;
  question: string;
  workTitle?: string;
  pipeline?: string;
  actions?: unknown[];
}
export interface LimitRow {
  kind: string;
  name: string;
  state: string;
  detail?: string;
}

/** One poll of the engine, narrowed to the pipelines in view. */
export interface Snapshot {
  at: number;
  status: AppStatus;
  /** Every pipeline's row. */
  pipelines: OverviewRow[];
  /** Ids of the pipelines being watched. */
  view: string[];
  /** Active items in those pipelines. */
  items: WorkRow[];
  needs: NeedRow[];
  limits: LimitRow[];
}

export type EventType = "item.started" | "item.step" | "item.needs-you" | "item.finished" | "pipeline.state" | "limit" | "engine";
export interface RunEvent {
  at: number;
  type: EventType;
  item?: number;
  pipeline?: string;
  step?: string;
  stage?: string;
  need?: number;
  text: string;
}

/** A pipeline's state as the dashboard words it. */
export function stateOf(r: OverviewRow): "Running" | "Stopped" | "Paused" | "Held" | "Errors" {
  if (r.paused || r.heldBy === "pipeline") return "Paused";
  if (r.heldBy) return "Held";
  if (r.running) return "Running";
  return r.errors ? "Errors" : "Stopped";
}

/** Where an item is, as `ns work list` prints it. */
export function atOf(w: WorkRow): string {
  return (w.steps ?? []).map((s) => `${s.step}${s.status === "running" ? "" : ` (${s.status})`}`).join(", ");
}

/** The command that answers a need. */
export function answerHint(n: NeedRow): string {
  if (n.kind === "error") return `ns work retry ${n.work_id}`;
  if (n.actions?.length) return `ns approve ${n.id}`;
  return `ns answer ${n.id} "text"`;
}

const needKind = (n: NeedRow) => (n.kind === "error" ? "error" : n.actions?.length ? "approval" : n.kind);

/** Ids of items that were active before and aren't now: the caller reads their final stage. */
export function leftIds(prev: Snapshot | null, next: Snapshot): number[] {
  if (!prev) return [];
  const now = new Set(next.items.map((w) => w.id));
  return prev.items.filter((w) => !now.has(w.id)).map((w) => w.id);
}

/** What changed between two polls. `finals` has the final stage of each item that left the active list. */
export function diffEvents(prev: Snapshot | null, next: Snapshot, finals: Record<number, string> = {}): RunEvent[] {
  if (!prev) return [];
  const at = next.at;
  const out: RunEvent[] = [];
  const was = new Map(prev.items.map((w) => [w.id, w]));
  const is = new Set(next.items.map((w) => w.id));
  for (const w of next.items) {
    const old = was.get(w.id);
    if (!old) {
      out.push({ at, type: "item.started", item: w.id, pipeline: w.pipeline, stage: w.stage, text: `#${w.id} started  ${w.pipeline}  "${w.title}"` });
      continue;
    }
    if (atOf(w) && atOf(w) !== atOf(old)) out.push({ at, type: "item.step", item: w.id, pipeline: w.pipeline, step: atOf(w), stage: w.stage, text: `#${w.id} at ${atOf(w)}` });
  }
  for (const w of next.items) {
    const old = was.get(w.id);
    if (w.stage !== "needs_you") continue;
    const had = new Set(prev.needs.filter((n) => n.work_id === w.id).map((n) => n.id));
    for (const n of next.needs.filter((x) => x.work_id === w.id && (!old || old.stage !== "needs_you" || !had.has(x.id)))) {
      out.push({ at, type: "item.needs-you", item: w.id, pipeline: w.pipeline, stage: w.stage, need: n.id, text: `#${w.id} needs you: ${needKind(n)} "${n.question.replace(/\s+/g, " ").slice(0, 120)}" (${answerHint(n)})` });
    }
  }
  for (const w of prev.items) {
    if (is.has(w.id)) continue;
    const stage = finals[w.id] ?? "finished";
    out.push({ at, type: "item.finished", item: w.id, pipeline: w.pipeline, stage, text: `#${w.id} ${stage}` });
  }
  const before = new Map(prev.pipelines.map((p) => [p.id, stateOf(p)]));
  for (const p of next.pipelines) {
    const b = before.get(p.id);
    if (b && b !== stateOf(p) && (next.view.includes(p.id) || prev.view.includes(p.id))) out.push({ at, type: "pipeline.state", pipeline: p.id, text: `${p.id} is now ${stateOf(p).toLowerCase()}` });
  }
  const blocked = (s: Snapshot) => new Map(s.limits.filter((l) => l.state !== "ok").map((l) => [`${l.kind}:${l.name}`, l]));
  const lb = blocked(prev), nb = blocked(next);
  for (const [k, l] of nb) if (!lb.has(k)) out.push({ at, type: "limit", text: `limit blocked: ${l.name}${l.detail ? ` (${l.detail})` : ""}` });
  for (const [k, l] of lb) if (!nb.has(k)) out.push({ at, type: "limit", text: `limit cleared: ${l.name}` });
  if (prev.status.paused !== next.status.paused) out.push({ at, type: "engine", text: next.status.paused ? "Night Shift paused: no new work starts" : "Night Shift resumed" });
  return out;
}

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

/** One event as a log line: `2026-12-13T18:00:02Z  #42 started  support  "Fix login"`. */
export function plainLine(e: RunEvent): string {
  return `${iso(e.at)}  ${e.text}`;
}

/** One event as an NDJSON line. */
export function jsonLine(e: RunEvent): string {
  const { at, type, item, pipeline, step, stage, need, text } = e;
  return JSON.stringify({ at: iso(at), type, ...(item !== undefined ? { item } : {}), ...(pipeline ? { pipeline } : {}), ...(step ? { step } : {}), ...(stage ? { stage } : {}), ...(need !== undefined ? { need } : {}), text });
}

/** `2 pipelines · 3 in flight · 1 needs you · limits ok` */
export function summaryLine(s: Snapshot): string {
  const rows = s.pipelines.filter((p) => s.view.includes(p.id));
  const blocked = s.limits.filter((l) => l.state !== "ok").length;
  return [`${rows.length} pipeline${rows.length === 1 ? "" : "s"}`, `${s.items.length} in flight`, `${s.needs.length} needs you`, blocked ? `${blocked} limit${blocked === 1 ? "" : "s"} blocked` : "limits ok"].join(" · ");
}

export interface RenderOpts {
  width: number;
  height: number;
  color: boolean;
  home?: string;
  version?: string;
  events?: RunEvent[];
}

const cut = (s: string, w: number) => (s.length > w ? `${s.slice(0, Math.max(0, w - 1))}…` : s);

/** The dashboard as text: every line cut to the width, and no ANSI when `color` is false. */
export function render(s: Snapshot, o: RenderOpts): string {
  const paint = (code: string, t: string) => (o.color ? `\x1b[${code}m${t}\x1b[0m` : t);
  const bold = (t: string) => paint("1", t);
  const dim = (t: string) => paint("2", t);
  const warn = (t: string) => paint("33", t);
  const lines: string[] = [];
  const st = s.status;
  lines.push(bold(`Night Shift ${o.version ?? st.version} · ${st.headless ? "headless" : "with window"} · up ${dur(st.uptimeSec)} · ${o.home ?? st.home}`));
  const rows = s.pipelines.filter((p) => s.view.includes(p.id));
  const state: string[] = [];
  if (st.paused) state.push(warn("Paused"));
  else if (st.pausedPipelines?.length) state.push(`${st.pausedPipelines.length} pipeline${st.pausedPipelines.length === 1 ? "" : "s"} paused`);
  if (st.focus?.length) state.push(`Focus: ${st.focus.join(", ")}`);
  const blocked = s.limits.filter((l) => l.state !== "ok");
  for (const l of blocked) state.push(warn(`Blocked: ${l.name}${l.detail ? ` (${l.detail})` : ""}`));
  if (state.length) lines.push(state.join(" · "));
  lines.push("");
  const tbl = table(
    rows.map((p) => ({ id: p.id, state: stateOf(p), "in flight": p.inFlight ?? 0, "needs you": p.needsYou ?? 0, today: p.today ?? 0, "avg cost": p.finished ? `$${(p.avgUsd ?? 0).toFixed(2)}` : "-", "avg time": p.finished && p.avgMs !== undefined ? dur(Math.round(p.avgMs / 1000)) : "-" })),
    ["id", "state", "in flight", "needs you", "today", "avg cost", "avg time"],
  );
  lines.push(...tbl.split("\n"));
  const small = o.width < 60 || o.height < 15;
  if (!small) {
    const needs = s.needs;
    const room = Math.max(0, o.height - lines.length - 2 - (needs.length ? Math.min(needs.length, 5) + 3 : 0) - 11);
    lines.push("", bold("Running items"));
    const items = s.items.slice(0, Math.max(3, room));
    lines.push(...(items.length ? table(items.map((w) => ({ id: `#${w.id}`, pipeline: w.pipeline, at: atOf(w), title: w.title })), ["id", "pipeline", "at", "title"]).split("\n") : [dim("(none)")]));
    if (s.items.length > items.length) lines.push(dim(`…and ${s.items.length - items.length} more`));
    if (needs.length) {
      lines.push("", warn(bold("Needs you")));
      lines.push(...table(needs.slice(0, 5).map((n) => ({ id: `#${n.id}`, item: `#${n.work_id}`, kind: needKind(n), question: n.question })), ["id", "item", "kind", "question"]).split("\n"));
      if (needs.length > 5) lines.push(dim(`…and ${needs.length - 5} more: ns needs list`));
      lines.push(dim('Answer in another terminal: ns approve <id> · ns reject <id> · ns answer <id> "text" · ns start opens the window'));
    }
    lines.push("", bold("Recent events"));
    const ev = (o.events ?? []).slice(-8);
    lines.push(...(ev.length ? ev.map((e) => `${new Date(e.at).toTimeString().slice(0, 8)}  ${e.text}`) : [dim("(nothing yet)")]));
    lines.push("", dim("q quit · d detach · p pause/resume all · r refresh"));
  } else lines.push("", dim("q quit · d detach"));
  return lines.map((l) => (o.color ? l : l.replace(/\x1b\[[0-9;]*m/g, ""))).map((l) => cutAnsi(l, o.width)).join("\n");
}

/** Cuts a line to `w` visible characters, keeping ANSI colour codes whole. */
function cutAnsi(line: string, w: number): string {
  if (!line.includes("\x1b")) return cut(line, w);
  let vis = 0, out = "";
  for (const part of line.split(/(\x1b\[[0-9;]*m)/)) {
    if (part.startsWith("\x1b")) out += part;
    else if (vis < w) {
      const take = part.slice(0, w - vis);
      out += take;
      vis += take.length;
    }
  }
  return `${out}\x1b[0m`;
}

/** Terminal control sequences the driver uses. */
export const TERM = { enter: "\x1b[?1049h\x1b[?25l", leave: "\x1b[?25h\x1b[?1049l", home: "\x1b[H" } as const;
