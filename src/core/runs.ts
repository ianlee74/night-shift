import type { DatabaseSync } from "node:sqlite";
import type { Link } from "../sdk/index.js";
import { contentHash, graphHash, versionLabel, type PipelineConfig } from "./graph.js";
import { CONFIG_KINDS } from "./config.js";
import { scrub, type Store, type WorkRow } from "./store.js";
import { normalize } from "./validate.js";

/** The graph hash a version is known by: of the pipeline as the app reads it now, normalized. */
export const versionKey = (p: PipelineConfig) => graphHash(normalize(p));
const keyOf = (raw: unknown) => versionKey(CONFIG_KINDS.pipeline.parse(raw) as PipelineConfig);

export type VersionSource = "save" | "import" | "bump" | "restore" | "run" | "migrated" | "describe" | "upgrade";

/** One step's figures in `Runs.versionAnalysis`. */
export interface VersionStep {
  runs: number;
  retried: number;
  status: Record<string, number>;
  avgMs: number;
  p90Ms: number;
  avgUsd: number;
  p90Usd: number;
  totalUsd: number;
  shareOfCost: number;
  outputs: Record<string, number>;
  errors: { text: string; n: number }[];
  ai: { provider: string; model: string | null; calls: number; failed: number; failovers: number; inTok: number; outTok: number; cacheRead: number; cacheWrite: number; usd: number; avgMs: number }[];
  tools: { connector: string; tool: string; calls: number; failed: number; avgMs: number }[];
  /** Ask me steps: the average time from asking to the answer, over answered branches. */
  waitMsAvg: number;
}

/**
 * Bookkeeping for graph runs: graph versions, an item's branches, step runs and the full logs
 * (every step's input and output, AI requests and responses, tool calls), trigger state and keys.
 */

export type BranchStatus = "ready" | "running" | "paused" | "needs_you" | "joined" | "done" | "failed" | "cancelled";
export const LIVE_BRANCH: readonly BranchStatus[] = ["ready", "running", "paused", "needs_you", "joined"];
const LIVE_STATUS_SQL = `b.status IN (${LIVE_BRANCH.map((s) => `'${s}'`).join(",")})`;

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
  status: "running" | "ok" | "error" | "needs_you" | "waiting" | "stopped" | "skipped";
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

  /** The current version (build number) of a pipeline, saving a new build when anything but Running changed. */
  versionOf(p: PipelineConfig): number {
    return this.saveVersion(p, "run").version;
  }

  /**
   * Saves a build when the pipeline's content differs from the newest build's (or `force`).
   * A new build keeps the newest build's major and minor unless `o` sets them. `sampleBase` is the
   * untouched sample it was made from (null: made from one, but how that looked isn't known).
   */
  saveVersion(
    p: PipelineConfig,
    source: VersionSource,
    o: { major?: number; minor?: number; note?: string; force?: boolean; sampleBase?: PipelineConfig | null } = {},
  ): { version: number; label: string; created: boolean } {
    return this.store.tx(() => {
      const n = normalize(p);
      const hash = contentHash(n);
      const last = this.db.prepare("SELECT version, major, minor, content_hash, data FROM graph_versions WHERE pipeline = ? ORDER BY version DESC LIMIT 1").get(p.id) as
        | { version: number; major: number; minor: number; content_hash: string | null; data: string }
        | undefined;
      const lastHash = last ? (last.content_hash ?? contentHash(normalize(JSON.parse(last.data) as PipelineConfig))) : undefined;
      if (last && lastHash === hash && !o.force) return { version: last.version, label: versionLabel(last), created: false };
      const version = (last?.version ?? 0) + 1;
      const major = o.major ?? last?.major ?? 1;
      const minor = o.minor ?? last?.minor ?? 0;
      this.db
        .prepare("INSERT INTO graph_versions (pipeline, version, hash, data, at, major, minor, content_hash, source, note, sample_base) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(p.id, version, graphHash(n), JSON.stringify(n), this.now(), major, minor, hash, source, o.note?.slice(0, 200) || null, o.sampleBase === undefined ? null : o.sampleBase ? JSON.stringify(normalize(o.sampleBase)) : "");
      return { version, label: versionLabel({ major, minor, version }), created: true };
    });
  }

  /** Raises the major or minor number: a new build with the newest build's settings. */
  raiseVersion(p: PipelineConfig, part: "major" | "minor", note?: string): { version: number; label: string } {
    return this.store.tx(() => {
      const last = this.db.prepare("SELECT major, minor, data FROM graph_versions WHERE pipeline = ? ORDER BY version DESC LIMIT 1").get(p.id) as { major: number; minor: number; data: string } | undefined;
      if (!last) this.saveVersion(p, "save");
      const cur = last ?? { major: 1, minor: 0, data: JSON.stringify(p) };
      const major = part === "major" ? cur.major + 1 : cur.major;
      const minor = part === "major" ? 0 : cur.minor + 1;
      return this.saveVersion(JSON.parse(cur.data) as PipelineConfig, "bump", { major, minor, note, force: true });
    });
  }

  versionRow(pipeline: string, version: number) {
    return this.db.prepare("SELECT version, major, minor, at, source, note, hash FROM graph_versions WHERE pipeline = ? AND version = ?").get(pipeline, version) as
      | { version: number; major: number; minor: number; at: number; source: string; note: string | null; hash: string }
      | undefined;
  }

  labelOf(pipeline: string, version: number | null | undefined): string | undefined {
    if (version == null) return undefined;
    const r = this.versionRow(pipeline, version);
    return r ? versionLabel(r) : undefined;
  }

  /** How many of a pipeline's items aren't done or cancelled (a failed one can still be retried). */
  unfinished(pipeline: string): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM work WHERE pipeline = ? AND stage NOT IN ('done','cancelled')").get(pipeline) as { n: number }).n);
  }

  /** Every build, newest first, with how many real (non-test) items are pinned to it. */
  listVersions(pipeline: string) {
    const rows = this.db
      .prepare(
        `SELECT g.version, g.major, g.minor, g.at, g.source, g.note,
           (SELECT COUNT(*) FROM work w WHERE w.pipeline = g.pipeline AND w.graph_version = g.version AND w.origin_ref NOT LIKE 'test-%') AS items
         FROM graph_versions g WHERE g.pipeline = ? ORDER BY g.version DESC`,
      )
      .all(pipeline) as { version: number; major: number; minor: number; at: number; source: string; note: string | null; items: number }[];
    return rows.map((r, i) => ({ ...r, items: Number(r.items), label: versionLabel(r), current: i === 0 }));
  }

  /**
   * Cost and time per build, or per group of builds. Item figures count an item under the version it
   * finished on; step figures count each step run under its own version. Test items are left out.
   */
  compare(pipeline: string, groups: { key: string; label: string; versions: number[] }[]) {
    const p90 = (xs: number[]) => {
      const s = [...xs].sort((a, b) => a - b);
      return s[Math.min(s.length - 1, Math.ceil(s.length * 0.9) - 1)] ?? 0;
    };
    const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
    const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    const columns = groups.map((g) => {
      const vs = g.versions.map(Number).filter(Number.isInteger).join(",") || "-1";
      const test = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM work w WHERE w.pipeline = ? AND w.graph_version IN (${vs}) AND w.origin_ref LIKE 'test-%'`).get(pipeline) as { n: number }).n);
      const works = this.db
        .prepare(
          `SELECT w.id, w.stage, w.created_at, w.updated_at,
             COALESCE((SELECT SUM(COALESCE(r.cost_usd, (SELECT SUM(c.cost_usd) FROM ai_calls c WHERE c.step_run = r.id), 0)) FROM step_runs r WHERE r.work_id = w.id), 0) AS cost,
             COALESCE((SELECT SUM(MAX(0, r.ended_at - r.started_at)) FROM step_runs r WHERE r.work_id = w.id AND r.ended_at IS NOT NULL), 0) AS ms
           FROM work w WHERE w.pipeline = ? AND w.graph_version IN (${vs}) AND w.origin_ref NOT LIKE 'test-%'`,
        )
        .all(pipeline) as { id: number; stage: string; created_at: number; updated_at: number; cost: number; ms: number }[];
      const fin = works.filter((w) => w.stage === "done" || w.stage === "failed");
      const done = fin.filter((w) => w.stage === "done").length;
      const costs = fin.map((w) => Number(w.cost));
      const times = fin.map((w) => Number(w.ms));
      const items = {
        finished: fin.length,
        done,
        failed: fin.length - done,
        test,
        successRate: fin.length ? done / fin.length : null,
        avgUsd: avg(costs),
        p90Usd: p90(costs),
        totalUsd: sum(costs),
        avgRunMs: avg(times),
        p90RunMs: p90(times),
        avgWallMs: avg(fin.map((w) => Math.max(0, w.updated_at - w.created_at))),
        first: works.length ? Math.min(...works.map((w) => w.created_at)) : null,
        last: works.length ? Math.max(...works.map((w) => w.created_at)) : null,
      };
      const runs = this.db
        .prepare(
          `SELECT r.step, r.status, r.started_at, r.ended_at,
             COALESCE(r.cost_usd, (SELECT SUM(c.cost_usd) FROM ai_calls c WHERE c.step_run = r.id), 0) AS cost
           FROM step_runs r JOIN work w ON w.id = r.work_id
           WHERE r.pipeline = ? AND r.graph_version IN (${vs}) AND w.origin_ref NOT LIKE 'test-%'`,
        )
        .all(pipeline) as { step: string; status: string; started_at: number; ended_at: number | null; cost: number }[];
      const steps: Record<string, { runs: number; avgMs: number; p90Ms: number; avgUsd: number; errors: number }> = {};
      const by = new Map<string, { ms: number[]; usd: number[]; errors: number }>();
      for (const r of runs) {
        const b = by.get(r.step) ?? { ms: [], usd: [], errors: 0 };
        by.set(r.step, b);
        if (r.ended_at != null && (r.status === "ok" || r.status === "error")) b.ms.push(Math.max(0, r.ended_at - r.started_at));
        b.usd.push(Number(r.cost));
        if (r.status === "error") b.errors++;
      }
      for (const [step, b] of by) steps[step] = { runs: b.usd.length, avgMs: avg(b.ms), p90Ms: p90(b.ms), avgUsd: avg(b.usd), errors: b.errors };
      return { key: g.key, label: g.label, versions: g.versions, items, steps };
    });
    return { columns };
  }

  /** The project a pipeline's newest kept version names: for a deleted pipeline, whose config is gone. */
  lastProject(pipeline: string): string | undefined {
    const r = this.db.prepare("SELECT data FROM graph_versions WHERE pipeline = ? ORDER BY version DESC LIMIT 1").get(pipeline) as { data: string } | undefined;
    if (!r) return undefined;
    try {
      const p = (JSON.parse(r.data) as { project?: unknown }).project;
      return typeof p === "string" && p ? p : undefined;
    } catch {
      return undefined;
    }
  }

  /** The pipeline as it was at a version (what a run is pinned to). */
  graphAt(pipeline: string, version: number): PipelineConfig | undefined {
    const r = this.db.prepare("SELECT data FROM graph_versions WHERE pipeline = ? AND version = ?").get(pipeline, version) as { data: string } | undefined;
    return r ? (JSON.parse(r.data) as PipelineConfig) : undefined;
  }

  /**
   * The untouched sample a pipeline was at `sampleVersion` made from: what its own edits are measured
   * against. Undefined when it isn't known (a file import, or a copy from before this was kept).
   */
  buildFromSample(pipeline: string, sampleVersion: number): PipelineConfig | undefined {
    const rows = this.db
      .prepare("SELECT data, sample_base FROM graph_versions WHERE pipeline = ? AND (source IN ('import', 'upgrade') OR sample_base IS NOT NULL) ORDER BY version DESC")
      .all(pipeline) as { data: string; sample_base: string | null }[];
    for (const r of rows) {
      const p = JSON.parse(r.data) as PipelineConfig;
      if (p.origin?.version !== sampleVersion) continue;
      // Builds from before the base was kept were always the sample as it came.
      return r.sample_base === null ? p : r.sample_base ? (JSON.parse(r.sample_base) as PipelineConfig) : undefined;
    }
    return undefined;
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
    /** How much its source text was trusted (see WorkRow.trust), and since when a person or a trusted label vouched for it. */
    trust?: WorkRow["trust"];
    approvedAt?: number | null;
  }): number {
    return this.store.tx(() => {
      const now = this.now();
      const r = this.db
        .prepare(
          `INSERT INTO work (pipeline, origin_connector, origin_ref, origin_url, origin_data, title, description, stage, links, created_at, updated_at, stage_since, graph_version, fields, trigger, visits, trust, approved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?)`,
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
          o.trust ?? null,
          o.approvedAt ?? null,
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
  /** Notes why open runs are about to be cut off, while they are still running. */
  noteOpenStepRuns(note: string) {
    this.db.prepare("UPDATE step_runs SET error = ? WHERE status = 'running'").run(note);
  }
  /** Runs that were still open when the app stopped. A note one already has is kept. */
  closeOpenStepRuns(note: string) {
    this.db.prepare("UPDATE step_runs SET status = 'stopped', ended_at = ?, error = COALESCE(error, ?) WHERE status = 'running'").run(this.now(), note);
  }

  logTool(c: { workId?: number; stepRun?: number; connector: string; tool: string; access: string; input: unknown; result?: unknown; ok: boolean; error?: string; ms: number }) {
    this.db
      .prepare(
        `INSERT INTO tool_calls (at, work_id, step_run, connector, tool, access, input, result, ok, error, duration_ms, graph_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT r.graph_version FROM step_runs r WHERE r.id = ?), (SELECT w.graph_version FROM work w WHERE w.id = ?)))`,
      )
      .run(this.now(), c.workId ?? null, c.stepRun ?? null, c.connector, c.tool, c.access, j(c.input), j(c.result), c.ok ? 1 : 0, c.error ?? null, c.ms, c.stepRun ?? null, c.workId ?? null);
  }
  /** Count one trigger check or blocker lookup in the hour's counter row. */
  countApi(c: { connector: string; pipeline?: string; trigger?: string; kind: "poll" | "blockers"; ok: boolean; ms: number }) {
    const hour = Math.floor(this.now() / 3_600_000) * 3_600_000;
    const ms = Math.max(0, Math.round(c.ms));
    this.db
      .prepare(
        `INSERT INTO api_counts (hour, connector, pipeline, trigger, kind, calls, failed, ms_total, ms_max) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT (hour, connector, pipeline, trigger, kind) DO UPDATE SET calls = calls + 1, failed = failed + excluded.failed, ms_total = ms_total + excluded.ms_total, ms_max = MAX(ms_max, excluded.ms_max)`,
      )
      .run(hour, c.connector, c.pipeline ?? "", c.trigger ?? "", c.kind, c.ok ? 0 : 1, ms, ms);
  }
  /** Whether a tool call or a trigger's check of this connection has worked since then. */
  workedSince(connector: string, at: number): boolean {
    if (this.store.setting<number>(`worked:${connector}`, -1) >= at) return true;
    return !!this.db.prepare("SELECT 1 FROM tool_calls WHERE connector = ? AND ok = 1 AND at >= ? LIMIT 1").get(connector, at);
  }
  /** Notes that a trigger's check worked: once for each time the connection was saved, as checks come often. */
  noteWorked(connector: string) {
    if (!this.workedSince(connector, this.store.configSavedAt("connector", connector))) this.store.setSetting(`worked:${connector}`, this.now());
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
  setTriggerState(pipeline: string, trigger: string, cursor: string | null, lastPoll: number | null) {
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

  // ── trust: where text came from ──

  /** Records a person's OK (or a label's) for an item: it counts as vouched for from now on. */
  setTrust(workId: number, trust: NonNullable<WorkRow["trust"]>, approvedAt: number | null) {
    this.db.prepare("UPDATE work SET trust = ?, approved_at = ? WHERE id = ?").run(trust, approvedAt, workId);
  }

  /** The items whose actions made this ref, in any pipeline (what `created_refs` holds), with how trusted each was. */
  madeFor(ref: string): { workId: number; trust: WorkRow["trust"]; approvedAt: number | null }[] {
    const rows = this.db
      .prepare("SELECT DISTINCT c.work_id AS workId, w.trust AS trust, w.approved_at AS approvedAt FROM created_refs c LEFT JOIN work w ON w.id = c.work_id WHERE c.ref = ?")
      .all(ref) as { workId: number | null; trust: WorkRow["trust"]; approvedAt: number | null }[];
    return rows.filter((r) => r.workId !== null) as { workId: number; trust: WorkRow["trust"]; approvedAt: number | null }[];
  }

  /**
   * Successful calls of these tools whose result holds `"key":value` (the logged result is JSON), with
   * when each was made and how trusted the item it was made for was. Calls made for no item have
   * `workId: null` (the Assistant, a person acting).
   */
  callsMaking(tools: string[], key: string, value: string | number): { at: number; workId: number | null; trust: WorkRow["trust"]; approvedAt: number | null; input: string | null }[] {
    const needle = `%${JSON.stringify(key)}:${JSON.stringify(value).replace(/([%_\\])/g, "\\$1")}%`;
    return this.db
      .prepare(
        `SELECT t.at AS at, t.work_id AS workId, w.trust AS trust, w.approved_at AS approvedAt, t.input AS input
         FROM tool_calls t LEFT JOIN work w ON w.id = t.work_id
         WHERE t.ok = 1 AND t.tool IN (${tools.map(() => "?").join(",")}) AND t.result LIKE ? ESCAPE '\\' ORDER BY t.at`,
      )
      .all(...tools, needle) as { at: number; workId: number | null; trust: WorkRow["trust"]; approvedAt: number | null; input: string | null }[];
  }

  /** Night Shift's own `add_labels` calls that added this label to this ref (the ref as the tool gives it back, in full). */
  labelledByUs(ref: string, label: string): { at: number; workId: number | null; trust: WorkRow["trust"]; approvedAt: number | null }[] {
    return this.callsMaking(["add_labels"], "ref", ref).filter((c) => {
      try {
        const labels = (JSON.parse(c.input ?? "{}") as { labels?: unknown }).labels;
        return Array.isArray(labels) && labels.includes(label);
      } catch {
        return false;
      }
    });
  }

  /** Whether the trigger's last check searched a public repo; null before one did. */
  triggerPublic(pipeline: string, trigger: string): boolean | null {
    const r = this.db.prepare("SELECT public FROM trigger_state WHERE pipeline = ? AND trigger = ?").get(pipeline, trigger) as { public: number | null } | undefined;
    return r?.public == null ? null : r.public === 1;
  }
  setTriggerPublic(pipeline: string, trigger: string, pub: boolean) {
    this.db.prepare("INSERT INTO trigger_state (pipeline, trigger, public) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET public = excluded.public").run(pipeline, trigger, pub ? 1 : 0);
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
      .prepare(`SELECT b.step, b.status, COUNT(*) AS n FROM branches b JOIN work w ON w.id = b.work_id WHERE w.pipeline = ? AND ${LIVE_STATUS_SQL} GROUP BY b.step, b.status`)
      .all(pipeline) as { step: string; status: string; n: number }[];
    const out: Record<string, Record<string, number>> = {};
    for (const r of rows) (out[r.step] ??= {})[r.status] = r.n;
    return out;
  }

  /**
   * Whole-pipeline totals for the canvas's Live strip. Counts work items (`work` rows), never branches,
   * so an item split across steps counts once. Active = running + waiting + needsYou, the same filter as
   * Overview's In flight. Done and failed are items that finished in the last 24 hours.
   */
  liveSummary(pipeline: string, isRunning: (id: number) => boolean, now = this.now()) {
    const act = this.db
      .prepare(`SELECT id, stage FROM work WHERE pipeline = ? AND graph_version IS NOT NULL AND stage IN ('running','needs_you')`)
      .all(pipeline) as { id: number; stage: string }[];
    let needsYou = 0;
    let running = 0;
    let waiting = 0;
    for (const r of act) {
      if (r.stage === "needs_you") needsYou++;
      else if (isRunning(r.id)) running++;
      else waiting++;
    }
    const fin = this.db
      .prepare(`SELECT stage, COUNT(*) n FROM work WHERE pipeline = ? AND graph_version IS NOT NULL AND stage IN ('done','failed') AND updated_at >= ? GROUP BY stage`)
      .all(pipeline, now - 86_400_000) as { stage: string; n: number }[];
    const n = (stage: string) => fin.find((r) => r.stage === stage)?.n ?? 0;
    return { active: act.length, running, waiting, needsYou, done24h: n("done"), failed24h: n("failed") };
  }

  /** Live items per step and status: each item once (oldest branch first), its branch count, capped. */
  liveItems(pipeline: string, cap = 10) {
    const rows = this.db
      .prepare(
        `SELECT b.step, b.status, w.id, w.title, COUNT(*) AS n, MIN(b.created_at) AS since, MIN(b.id) AS first FROM branches b JOIN work w ON w.id = b.work_id WHERE w.pipeline = ? AND ${LIVE_STATUS_SQL} GROUP BY b.step, b.status, w.id ORDER BY b.step, b.status, since, first`,
      )
      .all(pipeline) as { step: string; status: string; id: number; title: string; n: number }[];
    const out: Record<string, Record<string, { items: { id: number; title: string; n: number }[]; more: number }>> = {};
    for (const r of rows) {
      const g = ((out[r.step] ??= {})[r.status] ??= { items: [], more: 0 });
      if (g.items.length >= cap) g.more++;
      else g.items.push({ id: r.id, title: r.title.length > 80 ? `${r.title.slice(0, 80)}…` : r.title, n: r.n });
    }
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

  /**
   * Average cost and run time of a finished item on the current build and on the newest earlier build
   * that has finished items. Test items are left out. Null when there is nothing to compare.
   */
  versionTrend(pipeline: string) {
    const cur = this.db.prepare("SELECT version, major, minor FROM graph_versions WHERE pipeline = ? ORDER BY version DESC LIMIT 1").get(pipeline) as
      | { version: number; major: number; minor: number }
      | undefined;
    if (!cur) return null;
    const fin = "w.pipeline = ? AND w.stage IN ('done','failed') AND w.origin_ref NOT LIKE 'test-%'";
    const prevRow = this.db
      .prepare(`SELECT MAX(w.graph_version) AS v FROM work w WHERE ${fin} AND w.graph_version < ? AND w.graph_version IN (SELECT version FROM graph_versions WHERE pipeline = ?)`)
      .get(pipeline, cur.version, pipeline) as { v: number | null };
    if (prevRow.v == null) return null;
    const prev = this.versionRow(pipeline, prevRow.v);
    if (!prev) return null;
    const rows = this.db
      .prepare(
        `SELECT graph_version, COUNT(*) AS n, AVG(cost) AS avgUsd, AVG(ms) AS avgMs FROM (
           SELECT w.graph_version AS graph_version,
             (SELECT COALESCE(SUM(c.cost_usd), 0) FROM ai_calls c WHERE c.work_id = w.id) AS cost,
             MAX(0, (SELECT COALESCE(SUM(r.ended_at - r.started_at), 0) FROM step_runs r WHERE r.work_id = w.id AND r.ended_at IS NOT NULL)) AS ms
           FROM work w WHERE ${fin} AND w.graph_version IN (?, ?)
         ) GROUP BY graph_version`,
      )
      .all(pipeline, cur.version, prev.version) as { graph_version: number; n: number; avgUsd: number; avgMs: number }[];
    const side = (v: { version: number; major: number; minor: number }) => {
      const r = rows.find((x) => Number(x.graph_version) === v.version);
      return r ? { version: v.version, label: versionLabel(v), finished: Number(r.n), avgUsd: Number(r.avgUsd), avgMs: Number(r.avgMs) } : null;
    };
    const current = side(cur);
    const previous = side(prev);
    return current && previous ? { current, previous } : null;
  }

  // ── analysis of the current version ──

  /**
   * Figures for every run of the graph equal to `current` (all `graph_versions` rows that carry it, so
   * A→B→A counts both A's). Read only: it never saves a version. Test items (`test-…` refs) are
   * counted apart and left out of every other figure. Costs and times are kept forever, so there is
   * no time limit.
   */
  versionAnalysis(pipeline: string, current: PipelineConfig) {
    // Match by recomputed keys, not the stored hash column: that is written once and goes stale when
    // schema defaults or migrations change what the same graph hashes to.
    const key = keyOf(current);
    const rows = this.db.prepare("SELECT version, at, data, hash FROM graph_versions WHERE pipeline = ? ORDER BY version").all(pipeline) as { version: number; at: number; data: string; hash: string }[];
    const versions = rows
      .filter((r) => {
        try {
          return keyOf(JSON.parse(r.data)) === key;
        } catch {
          return r.hash === key;
        }
      })
      .map((r) => ({ version: r.version, at: r.at }));
    const p90 = (xs: number[]) => {
      const s = [...xs].sort((a, b) => a - b);
      return s[Math.min(s.length - 1, Math.ceil(s.length * 0.9) - 1)] ?? 0;
    };
    const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
    const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    const items = { total: 0, test: 0, finished: 0, done: 0, failed: 0, cancelled: 0, running: 0, needsYou: 0, avgUsd: 0, p90Usd: 0, totalUsd: 0, avgRunMs: 0, p90RunMs: 0, avgWallMs: 0 };
    const steps: Record<string, VersionStep> = {};
    const triggers: Record<string, { items: number }> = {};
    const out = { versions, since: versions[0]?.at ?? null, items, steps, triggers };
    if (!versions.length) return out;
    const vs = versions.map((v) => Number(v.version)).join(",");
    const real = "w.pipeline = ? AND w.graph_version IN (" + vs + ") AND w.origin_ref NOT LIKE 'test-%'";

    items.test = Number((this.db.prepare("SELECT COUNT(*) AS n FROM work w WHERE w.pipeline = ? AND w.graph_version IN (" + vs + ") AND w.origin_ref LIKE 'test-%'").get(pipeline) as { n: number }).n);
    const works = this.db.prepare("SELECT w.id, w.stage, w.trigger, w.created_at, w.updated_at FROM work w WHERE " + real).all(pipeline) as { id: number; stage: string; trigger: string | null; created_at: number; updated_at: number }[];
    items.total = works.length;
    for (const w of works) {
      if (w.trigger) (triggers[w.trigger] ??= { items: 0 }).items++;
      if (w.stage === "done") items.done++;
      else if (w.stage === "failed") items.failed++;
      else if (w.stage === "cancelled") items.cancelled++;
      else if (w.stage === "needs_you") items.needsYou++;
      else if (w.stage === "running") items.running++;
    }
    items.finished = items.done + items.failed;

    const runs = this.db
      .prepare(
        `SELECT r.id, r.work_id, r.branch_id, r.step, r.attempt, r.status, r.started_at, r.ended_at, r.error,
           COALESCE(r.cost_usd, (SELECT SUM(c.cost_usd) FROM ai_calls c WHERE c.step_run = r.id), 0) AS cost
         FROM step_runs r JOIN work w ON w.id = r.work_id
         WHERE r.pipeline = ? AND r.graph_version IN (${vs}) AND ${real} ORDER BY r.started_at, r.id`,
      )
      .all(pipeline, pipeline) as { id: number; work_id: number; branch_id: number | null; step: string; attempt: number; status: string; started_at: number; ended_at: number | null; error: string | null; cost: number }[];

    const finishedIds = new Set(works.filter((w) => w.stage === "done" || w.stage === "failed").map((w) => w.id));
    const perItem = new Map<number, { usd: number; ms: number }>();
    type StepTotals = { ms: number[]; usd: number[]; errors: Map<string, number>; waits: number[] };
    const by = new Map<string, StepTotals>();
    const last = new Map<string, typeof runs[number]>();
    for (const r of runs) {
      const s = (steps[r.step] ??= { runs: 0, retried: 0, status: { ok: 0, error: 0, needs_you: 0, stopped: 0, waiting: 0 }, avgMs: 0, p90Ms: 0, avgUsd: 0, p90Usd: 0, totalUsd: 0, shareOfCost: 0, outputs: {}, errors: [], ai: [], tools: [], waitMsAvg: 0 });
      const b: StepTotals = by.get(r.step) ?? { ms: [], usd: [], errors: new Map(), waits: [] };
      by.set(r.step, b);
      s.runs++;
      if (r.attempt > 1) s.retried++;
      s.status[r.status] = (s.status[r.status] ?? 0) + 1;
      const ms = r.ended_at != null ? Math.max(0, r.ended_at - r.started_at) : null;
      if (ms != null && (r.status === "ok" || r.status === "error")) b.ms.push(ms);
      b.usd.push(Number(r.cost));
      if (r.error) {
        const text = r.error.split("\n")[0]!.slice(0, 200);
        b.errors.set(text, (b.errors.get(text) ?? 0) + 1);
      }
      // Ask me: answering starts a new step run on the same branch; the wait is the gap from the waiting row.
      if (r.branch_id != null) {
        const key = `${r.branch_id}:${r.step}`;
        const prev = last.get(key);
        if (prev && prev.status === "needs_you") b.waits.push(r.started_at - prev.started_at);
        last.set(key, r);
      }
      if (finishedIds.has(r.work_id)) {
        const it = perItem.get(r.work_id) ?? { usd: 0, ms: 0 };
        it.usd += Number(r.cost);
        it.ms += ms ?? 0;
        perItem.set(r.work_id, it);
      }
    }
    const total = sum(runs.map((r) => Number(r.cost)));
    for (const [step, b] of by) {
      const s = steps[step]!;
      s.avgMs = avg(b.ms);
      s.p90Ms = p90(b.ms);
      s.avgUsd = avg(b.usd);
      s.p90Usd = p90(b.usd);
      s.totalUsd = sum(b.usd);
      s.shareOfCost = total > 0 ? s.totalUsd / total : 0;
      s.errors = [...b.errors].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([text, n]) => ({ text: String(scrub(text)), n }));
      s.waitMsAvg = avg(b.waits);
    }
    items.totalUsd = total;
    const costs = [...perItem.values()].map((x) => x.usd);
    const times = [...perItem.values()].map((x) => x.ms);
    items.avgUsd = avg(costs);
    items.p90Usd = p90(costs);
    items.avgRunMs = avg(times);
    items.p90RunMs = p90(times);
    items.avgWallMs = avg(works.filter((w) => finishedIds.has(w.id)).map((w) => Math.max(0, w.updated_at - w.created_at)));

    for (const r of this.db.prepare("SELECT b.via, COUNT(*) AS n FROM branches b JOIN work w ON w.id = b.work_id WHERE " + real + " AND b.via IS NOT NULL GROUP BY b.via").all(pipeline) as { via: string; n: number }[]) {
      const i = r.via.indexOf(":");
      if (i < 0) continue;
      const s = steps[r.via.slice(0, i)];
      if (s) s.outputs[r.via.slice(i + 1)] = r.n;
    }

    const scope = `r.pipeline = ? AND r.graph_version IN (${vs}) AND ${real}`;
    for (const r of this.db
      .prepare(
        `SELECT r.step, c.provider, c.model, COUNT(*) AS calls, SUM(CASE WHEN c.ok = 0 THEN 1 ELSE 0 END) AS failed, SUM(CASE WHEN c.failover_from IS NOT NULL THEN 1 ELSE 0 END) AS failovers,
           COALESCE(SUM(c.input_tokens), 0) AS inTok, COALESCE(SUM(c.output_tokens), 0) AS outTok, COALESCE(SUM(c.cache_read), 0) AS cacheRead, COALESCE(SUM(c.cache_write), 0) AS cacheWrite,
           COALESCE(SUM(c.cost_usd), 0) AS usd, COALESCE(AVG(c.duration_ms), 0) AS avgMs
         FROM ai_calls c JOIN step_runs r ON r.id = c.step_run JOIN work w ON w.id = r.work_id WHERE ${scope} GROUP BY r.step, c.provider, c.model ORDER BY usd DESC`,
      )
      .all(pipeline, pipeline) as { step: string; provider: string; model: string | null; calls: number; failed: number; failovers: number; inTok: number; outTok: number; cacheRead: number; cacheWrite: number; usd: number; avgMs: number }[]) {
      const s = steps[r.step];
      if (s && s.ai.length < 5) s.ai.push({ provider: r.provider, model: r.model, calls: r.calls, failed: r.failed, failovers: r.failovers, inTok: r.inTok, outTok: r.outTok, cacheRead: r.cacheRead, cacheWrite: r.cacheWrite, usd: r.usd, avgMs: r.avgMs });
    }
    for (const r of this.db
      .prepare(
        `SELECT r.step, t.connector, t.tool, COUNT(*) AS calls, SUM(CASE WHEN t.ok = 0 THEN 1 ELSE 0 END) AS failed, COALESCE(AVG(t.duration_ms), 0) AS avgMs
         FROM tool_calls t JOIN step_runs r ON r.id = t.step_run JOIN work w ON w.id = r.work_id WHERE ${scope} GROUP BY r.step, t.connector, t.tool ORDER BY calls DESC`,
      )
      .all(pipeline, pipeline) as { step: string; connector: string; tool: string; calls: number; failed: number; avgMs: number }[]) {
      const s = steps[r.step];
      if (s && s.tools.length < 5) s.tools.push({ connector: r.connector, tool: r.tool, calls: r.calls, failed: r.failed, avgMs: r.avgMs });
    }
    return out;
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
