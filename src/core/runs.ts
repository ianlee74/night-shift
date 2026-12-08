import type { DatabaseSync } from "node:sqlite";
import type { Link } from "../sdk/index.js";
import { graphHash, type PipelineConfig } from "./graph.js";
import type { Store, WorkRow } from "./store.js";

/**
 * Bookkeeping for graph runs: graph versions, an item's branches, step runs and the full logs
 * (every step's input and output, AI requests and responses, tool calls), trigger state and keys.
 */

export type BranchStatus = "ready" | "running" | "paused" | "needs_you" | "joined" | "done" | "failed" | "cancelled";
export const LIVE_BRANCH: readonly BranchStatus[] = ["ready", "running", "paused", "needs_you", "joined"];

export interface BranchRow {
  id: number;
  work_id: number;
  step: string;
  /** The edge it arrived by: "<from>:<output>" (Join counts arrivals by line). */
  via: string | null;
  status: BranchStatus;
  not_before: number | null;
  attempts: number;
  reason: string | null;
  token: string | null;
  released: number;
  created_at: number;
  updated_at: number;
}

export interface StepRunRow {
  id: number;
  work_id: number;
  branch_id: number | null;
  pipeline: string;
  step: string;
  kind: string;
  attempt: number;
  graph_version: number | null;
  started_at: number;
  ended_at: number | null;
  status: "running" | "ok" | "error" | "needs_you" | "waiting" | "stopped";
  output: string | null;
  input: string | null;
  result: string | null;
  error: string | null;
  cost_usd: number | null;
}

const j = (v: unknown) => (v === undefined ? null : JSON.stringify(v));

export class Runs {
  constructor(
    private readonly store: Store,
    private readonly now: () => number,
  ) {}
  private get db(): DatabaseSync {
    return this.store.db;
  }

  // ── graph versions ──

  /** The current version of a pipeline's graph, saving a new one when the graph changed. */
  versionOf(p: PipelineConfig): number {
    const hash = graphHash(p);
    const last = this.db.prepare("SELECT version, hash FROM graph_versions WHERE pipeline = ? ORDER BY version DESC LIMIT 1").get(p.id) as { version: number; hash: string } | undefined;
    if (last?.hash === hash) return last.version;
    const version = (last?.version ?? 0) + 1;
    this.db.prepare("INSERT INTO graph_versions (pipeline, version, hash, data, at) VALUES (?, ?, ?, ?, ?)").run(p.id, version, hash, JSON.stringify(p), this.now());
    return version;
  }

  /** The pipeline as it was at a version (what a run is pinned to). */
  graphAt(pipeline: string, version: number): PipelineConfig | undefined {
    const r = this.db.prepare("SELECT data FROM graph_versions WHERE pipeline = ? AND version = ?").get(pipeline, version) as { data: string } | undefined;
    return r ? (JSON.parse(r.data) as PipelineConfig) : undefined;
  }

  // ── items ──

  createItem(o: {
    pipeline: string;
    version: number;
    trigger: string;
    connector: string;
    ref: string;
    url?: string;
    title: string;
    body?: string;
    data?: unknown;
    fields: Record<string, unknown>;
    first: { step: string; via: string }[];
  }): number {
    return this.store.tx(() => {
      const now = this.now();
      const r = this.db
        .prepare(
          `INSERT INTO work (pipeline, origin_connector, origin_ref, origin_url, origin_data, title, description, stage, links, created_at, updated_at, stage_since, graph_version, fields, trigger, visits)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, '{}')`,
        )
        .run(
          o.pipeline,
          o.connector,
          o.ref,
          o.url ?? null,
          j(o.data),
          o.title,
          o.body ?? "",
          JSON.stringify([{ connector: o.connector, ref: o.ref, url: o.url, title: o.title, role: "origin" } satisfies Link]),
          now,
          now,
          now,
          o.version,
          JSON.stringify(o.fields),
          o.trigger,
        );
      const id = Number(r.lastInsertRowid);
      this.db.prepare("INSERT INTO stage_events (work_id, pipeline, stage, entered_at) VALUES (?, ?, 'running', ?)").run(id, o.pipeline, now);
      this.store.event(id, "intake", `Taken in by ${o.trigger}${o.connector ? ` from ${o.connector}` : ""}: ${o.title}`);
      for (const f of o.first) this.addBranch(id, f.step, f.via);
      return id;
    });
  }

  fields(w: WorkRow): Record<string, unknown> {
    return w.fields ? (JSON.parse(w.fields) as Record<string, unknown>) : {};
  }
  setFields(workId: number, add: Record<string, unknown>) {
    const w = this.store.work(workId)!;
    this.store.update(workId, { fields: JSON.stringify({ ...this.fields(w), ...add }) });
  }
  visits(w: WorkRow): Record<string, number> {
    return w.visits ? (JSON.parse(w.visits) as Record<string, number>) : {};
  }
  countVisit(workId: number, step: string) {
    const v = this.visits(this.store.work(workId)!);
    v[step] = (v[step] ?? 0) + 1;
    this.store.update(workId, { visits: JSON.stringify(v) });
  }

  // ── branches ──

  addBranch(workId: number, step: string, via: string | null, status: BranchStatus = "ready"): number {
    const now = this.now();
    const r = this.db.prepare("INSERT INTO branches (work_id, step, via, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(workId, step, via, status, now, now);
    return Number(r.lastInsertRowid);
  }
  branch(id: number) {
    return this.db.prepare("SELECT * FROM branches WHERE id = ?").get(id) as BranchRow | undefined;
  }
  branches(workId: number): BranchRow[] {
    return this.db.prepare("SELECT * FROM branches WHERE work_id = ? ORDER BY id").all(workId) as unknown as BranchRow[];
  }
  liveBranches(workId: number): BranchRow[] {
    return this.branches(workId).filter((b) => LIVE_BRANCH.includes(b.status));
  }
  /** Branches ready to run now, oldest first. */
  dueBranches(now: number): BranchRow[] {
    return this.db.prepare("SELECT * FROM branches WHERE status = 'ready' AND (not_before IS NULL OR not_before <= ?) ORDER BY id").all(now) as unknown as BranchRow[];
  }
  setBranch(id: number, set: Partial<Omit<BranchRow, "id">>) {
    const keys = Object.keys(set);
    if (!keys.length) return;
    this.db.prepare(`UPDATE branches SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => (set as Record<string, string | number | null>)[k]!), this.now(), id);
  }
  /** Branches that were running when the app stopped. */
  runningBranches(): BranchRow[] {
    return this.db.prepare("SELECT * FROM branches WHERE status = 'running'").all() as unknown as BranchRow[];
  }

  // ── step runs (the log) ──

  startStep(o: { workId: number; branchId: number | null; pipeline: string; step: string; kind: string; attempt: number; version: number | null; input: unknown }): number {
    const r = this.db
      .prepare("INSERT INTO step_runs (work_id, branch_id, pipeline, step, kind, attempt, graph_version, started_at, status, input) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?)")
      .run(o.workId, o.branchId, o.pipeline, o.step, o.kind, o.attempt, o.version, this.now(), j(o.input));
    return Number(r.lastInsertRowid);
  }
  endStep(id: number, o: { status: StepRunRow["status"]; output?: string | null; result?: unknown; error?: string | null }) {
    const cost = (this.db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS c FROM ai_calls WHERE step_run = ?").get(id) as { c: number }).c;
    this.db.prepare("UPDATE step_runs SET ended_at = ?, status = ?, output = ?, result = ?, error = ?, cost_usd = ? WHERE id = ?").run(this.now(), o.status, o.output ?? null, j(o.result), o.error ?? null, cost, id);
  }
  /** Adds to a step run's recorded input (e.g. the prompt as it was filled in). */
  noteInput(id: number, add: Record<string, unknown>) {
    const r = this.db.prepare("SELECT input FROM step_runs WHERE id = ?").get(id) as { input: string | null } | undefined;
    if (!r) return;
    const cur = r.input ? (JSON.parse(r.input) as Record<string, unknown>) : {};
    this.db.prepare("UPDATE step_runs SET input = ? WHERE id = ?").run(JSON.stringify({ ...cur, ...add }), id);
  }
  stepRuns(workId: number): StepRunRow[] {
    return this.db.prepare("SELECT * FROM step_runs WHERE work_id = ? ORDER BY id").all(workId) as unknown as StepRunRow[];
  }
  stepRun(id: number): StepRunRow | undefined {
    return this.db.prepare("SELECT * FROM step_runs WHERE id = ?").get(id) as StepRunRow | undefined;
  }
  /** Runs that were still open when the app stopped. */
  closeOpenStepRuns(note: string) {
    this.db.prepare("UPDATE step_runs SET status = 'stopped', ended_at = ?, error = ? WHERE status = 'running'").run(this.now(), note);
  }

  logTool(c: { workId?: number; stepRun?: number; connector: string; tool: string; access: string; input: unknown; result?: unknown; ok: boolean; error?: string; ms: number }) {
    this.db
      .prepare("INSERT INTO tool_calls (at, work_id, step_run, connector, tool, access, input, result, ok, error, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(this.now(), c.workId ?? null, c.stepRun ?? null, c.connector, c.tool, c.access, j(c.input), j(c.result), c.ok ? 1 : 0, c.error ?? null, c.ms);
  }
  toolCalls(f: { workId?: number; stepRun?: number }) {
    const [col, v] = f.stepRun !== undefined ? ["step_run", f.stepRun] : ["work_id", f.workId ?? 0];
    return this.db.prepare(`SELECT * FROM tool_calls WHERE ${col} = ? ORDER BY id`).all(v);
  }
  aiCallsFor(f: { workId?: number; stepRun?: number }) {
    const [col, v] = f.stepRun !== undefined ? ["c.step_run", f.stepRun] : ["c.work_id", f.workId ?? 0];
    return this.db.prepare(`SELECT c.*, l.request, l.response FROM ai_calls c LEFT JOIN ai_logs l ON l.call_id = c.id WHERE ${col} = ? ORDER BY c.id`).all(v);
  }

  // ── triggers ──

  triggerState(pipeline: string, trigger: string) {
    return (this.db.prepare("SELECT cursor, last_poll FROM trigger_state WHERE pipeline = ? AND trigger = ?").get(pipeline, trigger) as { cursor: string | null; last_poll: number | null } | undefined) ?? { cursor: null, last_poll: null };
  }
  /** What the trigger's search was (a hash) when it last marked items as left; null before the first time. */
  triggerScope(pipeline: string, trigger: string): string | null {
    return (this.db.prepare("SELECT scope FROM trigger_state WHERE pipeline = ? AND trigger = ?").get(pipeline, trigger) as { scope: string | null } | undefined)?.scope ?? null;
  }
  setTriggerScope(pipeline: string, trigger: string, scope: string) {
    this.db.prepare("INSERT INTO trigger_state (pipeline, trigger, scope) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET scope = excluded.scope").run(pipeline, trigger, scope);
  }
  setTriggerState(pipeline: string, trigger: string, cursor: string | null, lastPoll: number) {
    this.db
      .prepare("INSERT INTO trigger_state (pipeline, trigger, cursor, last_poll) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET cursor = excluded.cursor, last_poll = excluded.last_poll")
      .run(pipeline, trigger, cursor, lastPoll);
  }
  triggerKey(pipeline: string, trigger: string, key: string) {
    return this.db.prepare("SELECT work_id, fired_at FROM trigger_keys WHERE pipeline = ? AND trigger = ? AND key = ?").get(pipeline, trigger, key) as { work_id: number | null; fired_at: number } | undefined;
  }
  setTriggerKey(pipeline: string, trigger: string, key: string, workId: number | null) {
    this.db
      .prepare("INSERT INTO trigger_keys (pipeline, trigger, key, work_id, fired_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET work_id = excluded.work_id, fired_at = excluded.fired_at")
      .run(pipeline, trigger, key, workId, this.now());
  }

  /** Something an Action of this pipeline made, so its own triggers skip it (no echo loops). */
  noteCreated(pipeline: string, connector: string, ref: string, workId: number) {
    this.db.prepare("INSERT OR IGNORE INTO created_refs (pipeline, connector, ref, work_id) VALUES (?, ?, ?, ?)").run(pipeline, connector, ref, workId);
  }
  madeHere(pipeline: string, connector: string, ref: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM created_refs WHERE pipeline = ? AND connector = ? AND ref = ?").get(pipeline, connector, ref);
  }

  // ── numbers for the canvas and the overview ──

  /** Per step: runs, average and 90th-percentile time and cost, over the last `days`. */
  stepStats(pipeline: string, days = 30) {
    const since = this.now() - days * 86_400_000;
    const rows = this.db
      .prepare("SELECT step, ended_at - started_at AS ms, COALESCE(cost_usd, 0) AS cost FROM step_runs WHERE pipeline = ? AND started_at >= ? AND ended_at IS NOT NULL AND status IN ('ok','needs_you')")
      .all(pipeline, since) as { step: string; ms: number; cost: number }[];
    const by = new Map<string, { ms: number[]; cost: number[] }>();
    for (const r of rows) {
      const b = by.get(r.step) ?? { ms: [], cost: [] };
      b.ms.push(r.ms);
      b.cost.push(r.cost);
      by.set(r.step, b);
    }
    const p90 = (xs: number[]) => {
      const s = [...xs].sort((a, b) => a - b);
      return s[Math.min(s.length - 1, Math.ceil(s.length * 0.9) - 1)] ?? 0;
    };
    const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
    return Object.fromEntries([...by].map(([step, b]) => [step, { runs: b.ms.length, avgMs: avg(b.ms), p90Ms: p90(b.ms), avgUsd: avg(b.cost), p90Usd: p90(b.cost) }]));
  }

  /** Live counts per step: branches at it by status. */
  liveCounts(pipeline: string) {
    const rows = this.db
      .prepare("SELECT b.step, b.status, COUNT(*) AS n FROM branches b JOIN work w ON w.id = b.work_id WHERE w.pipeline = ? AND b.status IN ('ready','running','paused','needs_you','joined') GROUP BY b.step, b.status")
      .all(pipeline) as { step: string; status: string; n: number }[];
    const out: Record<string, Record<string, number>> = {};
    for (const r of rows) (out[r.step] ??= {})[r.status] = r.n;
    return out;
  }

  /** How many items took each line in the last day: "<from>:<output>-><to>" → count. */
  edgeCounts(pipeline: string, sinceMs: number) {
    const rows = this.db
      .prepare("SELECT b.via, b.step, COUNT(*) AS n FROM branches b JOIN work w ON w.id = b.work_id WHERE w.pipeline = ? AND b.created_at >= ? AND b.via IS NOT NULL GROUP BY b.via, b.step")
      .all(pipeline, sinceMs) as { via: string; step: string; n: number }[];
    return Object.fromEntries(rows.map((r) => [`${r.via}->${r.step}`, r.n]));
  }

  /** One row per pipeline for the overview. */
  overview(pipeline: string) {
    const dayStart = new Date(this.now());
    dayStart.setHours(0, 0, 0, 0);
    const since = dayStart.getTime();
    const q = <T>(sql: string, ...a: (string | number)[]) => this.db.prepare(sql).get(...a) as T;
    const inFlight = q<{ n: number }>("SELECT COUNT(*) AS n FROM work WHERE pipeline = ? AND graph_version IS NOT NULL AND stage IN ('running','needs_you')", pipeline).n;
    const needsYou = q<{ n: number }>("SELECT COUNT(*) AS n FROM work WHERE pipeline = ? AND graph_version IS NOT NULL AND stage = 'needs_you'", pipeline).n;
    const today = q<{ n: number }>("SELECT COUNT(*) AS n FROM work WHERE pipeline = ? AND graph_version IS NOT NULL AND created_at >= ?", pipeline, since).n;
    const finished = this.db
      .prepare("SELECT w.id, (SELECT COALESCE(SUM(cost_usd), 0) FROM ai_calls c WHERE c.work_id = w.id) AS cost, (SELECT COALESCE(SUM(r.ended_at - r.started_at), 0) FROM step_runs r WHERE r.work_id = w.id AND r.ended_at IS NOT NULL) AS ms FROM work w WHERE w.pipeline = ? AND w.graph_version IS NOT NULL AND w.stage IN ('done','failed') ORDER BY w.id DESC LIMIT 200")
      .all(pipeline) as { id: number; cost: number; ms: number }[];
    const avgUsd = finished.length ? finished.reduce((a, b) => a + b.cost, 0) / finished.length : 0;
    // Run time of a finished item: its step runs added up (waits on you or on a timer aren't step runs).
    const avgMs = finished.length ? finished.reduce((a, b) => a + Math.max(0, Number(b.ms)), 0) / finished.length : 0;
    // Starts and ends in the last hour, for the activity strip.
    const hour = this.now() - 3_600_000;
    const starts = (this.db.prepare("SELECT created_at AS at FROM work WHERE pipeline = ? AND graph_version IS NOT NULL AND created_at >= ?").all(pipeline, hour) as { at: number }[]).map((r) => r.at);
    const ends = (this.db.prepare("SELECT updated_at AS at, stage FROM work WHERE pipeline = ? AND graph_version IS NOT NULL AND stage IN ('done','failed','cancelled') AND updated_at >= ?").all(pipeline, hour) as { at: number; stage: string }[]).map((r) => ({ at: r.at, stage: r.stage }));
    return { inFlight, needsYou, today, avgUsd, avgMs, finished: finished.length, starts, ends };
  }

  // ── retention of the full logs ──

  /** Drops full logs older than `days` (0 keeps them). Costs, times and the run's path stay. */
  pruneLogs(days: number): { ai: number; tools: number; steps: number } {
    if (days <= 0) return { ai: 0, tools: 0, steps: 0 };
    const before = this.now() - days * 86_400_000;
    const ai = Number(this.db.prepare("DELETE FROM ai_logs WHERE at < ?").run(before).changes);
    const tools = Number(this.db.prepare("UPDATE tool_calls SET input = NULL, result = NULL WHERE at < ? AND (input IS NOT NULL OR result IS NOT NULL)").run(before).changes);
    const steps = Number(this.db.prepare("UPDATE step_runs SET input = NULL, result = NULL WHERE started_at < ? AND (input IS NOT NULL OR result IS NOT NULL)").run(before).changes);
    return { ai, tools, steps };
  }
}
