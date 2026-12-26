import type { Engine } from "../core/engine.js";
import type { WorkRow } from "../core/store.js";
import { itemRef, safeJson } from "../shared/reference.js";
import {
  AUTO_MIN_SAMPLES,
  GRID_STAGES,
  STAGE_LABELS,
  type AiCallRow,
  type AttentionGroup,
  type AttentionItem,
  type CellState,
  type GridCell,
  type GridRow,
  type GridStage,
  type StageStat,
  type RunsList,
  type UsageBy,
  type ApiBy,
  type ApiTotals,
  type ApiUsage,
  type ProviderUsage,
  type UsageFigures,
  type UsageSummary,
  type UsageTotals,
  type ProjectSummary,
  type WorkGrid,
} from "../shared/ui.js";

/**
 * The UI's read-only reports, computed from SQLite: Home's counts per pipeline and stage and its
 * Needs attention rows, the Runs list, and the Usage page's rollups.
 */

const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** How far back stage statistics look. */
export const STATS_DAYS = 30;
/** An active item whose cost in a stage passes this many times the usual (90th percentile) shows. */
const COSTLY_FACTOR = 2;

/** Nearest-rank percentile of sorted values. */
const pct = (xs: number[], p: number) => xs[Math.min(xs.length - 1, Math.max(0, Math.ceil(p * xs.length) - 1))]!;

/**
 * Per stage, the time and cost items spent there, from items that finished in the last `days`.
 * An item's visits to one stage (a rework) add up; time waiting on you is left out.
 */
export function stageStats(e: Engine, pipeline: string, now = e.now(), days = STATS_DAYS): Record<string, StageStat> {
  const since = now - days * DAY;
  const times = e.store.db
    .prepare(
      `SELECT se.stage AS stage, SUM(se.left_at - se.entered_at) AS ms FROM stage_events se JOIN work w ON w.id = se.work_id
       WHERE se.pipeline = ? AND w.stage = 'done' AND w.updated_at >= ? AND se.left_at IS NOT NULL AND se.waiting_on_you = 0
       GROUP BY se.work_id, se.stage`,
    )
    .all(pipeline, since) as { stage: string; ms: number }[];
  const costs = e.store.db
    .prepare(
      `SELECT a.stage AS stage, SUM(a.cost_usd) AS usd FROM ai_calls a JOIN work w ON w.id = a.work_id
       WHERE w.pipeline = ? AND w.stage = 'done' AND w.updated_at >= ? AND a.cost_usd IS NOT NULL AND a.stage IS NOT NULL
       GROUP BY a.work_id, a.stage`,
    )
    .all(pipeline, since) as { stage: string; usd: number }[];
  const by = <T extends { stage: string }>(rows: T[], f: (r: T) => number) => {
    const m = new Map<string, number[]>();
    for (const r of rows) m.set(r.stage, [...(m.get(r.stage) ?? []), f(r)]);
    for (const v of m.values()) v.sort((a, b) => a - b);
    return m;
  };
  const t = by(times, (r) => r.ms / 1000);
  const c = by(costs, (r) => r.usd);
  const out: Record<string, StageStat> = {};
  for (const stage of new Set([...t.keys(), ...c.keys()])) {
    const ts = t.get(stage) ?? [];
    const cs = c.get(stage) ?? [];
    out[stage] = {
      n: ts.length,
      medianSec: ts.length ? Math.round(median(ts)) : 0,
      p90Sec: ts.length ? Math.round(pct(ts, 0.9)) : 0,
      costN: cs.length,
      ...(cs.length ? { medianUsd: median(cs), p90Usd: pct(cs, 0.9) } : {}),
    };
  }
  return out;
}

/** The overview refreshes often; stage statistics are recomputed at most every few minutes. */
const STATS_TTL_MS = 5 * 60_000;
const statsCache = new WeakMap<Engine, Map<string, { at: number; stats: Record<string, StageStat> }>>();

/** Questions and approvals turn red after a day. */
const NEEDS_RED_MS = DAY;
const FAILED_SHOWN_MS = 7 * DAY;

export function workGrid(e: Engine, now = e.now()): WorkGrid {
  const s = e.store;
  const pipelines = s.listConfig("pipeline");
  const rows = s.db
    .prepare("SELECT * FROM work WHERE stage NOT IN ('done','failed','cancelled') OR (stage = 'failed' AND updated_at >= ?) OR (stage = 'done' AND updated_at >= ?)")
    .all(now - FAILED_SHOWN_MS, now - DAY) as unknown as WorkRow[];

  let cache = statsCache.get(e);
  if (!cache) statsCache.set(e, (cache = new Map()));
  const statsOf = (pipeline: string) => {
    const c = cache.get(pipeline);
    if (c && now - c.at < STATS_TTL_MS && now >= c.at) return c.stats;
    const stats = stageStats(e, pipeline, now);
    cache.set(pipeline, { at: now, stats });
    return stats;
  };
  const cellState = (stage: GridStage, cell: GridCell): CellState => {
    if (!cell.count) return "normal";
    if (stage === "failed") return "red";
    const age = cell.oldestSince === null ? 0 : now - cell.oldestSince;
    if (stage === "needs_you") return age > NEEDS_RED_MS ? "red" : "amber";
    return "normal";
  };

  const grid = new Map<string, GridRow>();
  const rowOf = (id: string) => {
    let r = grid.get(id);
    if (!r) {
      const p = pipelines.find((x) => x.id === id);
      const cells = Object.fromEntries(GRID_STAGES.map((st) => [st, { count: 0, oldestSince: null, state: "normal" }])) as unknown as Record<GridStage, GridCell>;
      r = { pipeline: id, name: p?.name ?? id, automation: p?.running ?? false, cells };
      grid.set(id, r);
    }
    return r;
  };
  for (const p of pipelines) rowOf(p.id);

  const totals = { active: 0, needsYou: 0, failed24h: 0, done24h: 0 };
  const failed: AttentionItem[] = [];
  const costly: AttentionItem[] = [];
  const stageCost = e.store.db.prepare("SELECT SUM(cost_usd) AS usd FROM ai_calls WHERE work_id = ? AND stage = ? AND cost_usd IS NOT NULL");
  const item = (w: WorkRow, detail?: string): AttentionItem => ({ id: w.id, title: w.title, pipeline: w.pipeline, stage: w.stage, detail: detail ?? w.reason ?? undefined, ageMs: now - w.stage_since });

  for (const w of rows) {
    if (w.stage === "done") {
      totals.done24h++;
      continue;
    }
    const stage: GridStage | undefined = (GRID_STAGES as readonly string[]).includes(w.stage) ? (w.stage as GridStage) : undefined;
    if (w.stage === "failed") {
      failed.push(item(w));
      if (w.updated_at < now - DAY) continue;
      totals.failed24h++;
    } else {
      totals.active++;
      if (w.stage === "needs_you") totals.needsYou++;
    }
    if (!stage) continue;
    const cell = rowOf(w.pipeline).cells[stage];
    cell.count++;
    const since = w.stage === "failed" ? w.updated_at : w.stage_since;
    if (cell.oldestSince === null || since < cell.oldestSince) cell.oldestSince = since;

    if (w.stage !== "failed") {
      const st = statsOf(w.pipeline)[w.stage];
      if (st && st.costN >= AUTO_MIN_SAMPLES && st.p90Usd) {
        const usd = (stageCost.get(w.id, w.stage) as { usd: number | null } | undefined)?.usd ?? 0;
        if (usd > COSTLY_FACTOR * st.p90Usd) costly.push(item(w, `${STAGE_LABELS[w.stage] ?? w.stage} has cost $${usd.toFixed(2)}; usually up to $${st.p90Usd.toFixed(2)}`));
      }
    }
  }
  for (const r of grid.values()) for (const st of GRID_STAGES) r.cells[st].state = cellState(st, r.cells[st]);

  // ── needs attention, worst first ──
  const groups: AttentionGroup[] = [];
  if (failed.length)
    groups.push({
      key: "failed",
      kind: "failed",
      severity: "red",
      title: `${failed.length} failed ${failed.length === 1 ? "item" : "items"} this week`,
      items: failed,
      action: { label: "Show failed", page: "work", filter: { stage: "failed" } },
    });
  const open = s.listNeeds({ open: true });
  const needsItems = (list: typeof open) =>
    list.map((n) => {
      const w = s.work(n.work_id);
      return { id: n.work_id, title: w?.title ?? `#${n.work_id}`, pipeline: w?.pipeline ?? "", stage: "needs_you", detail: n.question, ageMs: now - n.created_at };
    });
  const withActions = new Set((s.db.prepare("SELECT DISTINCT needs_id FROM actions").all() as { needs_id: number }[]).map((r) => r.needs_id));
  const approvals = open.filter((n) => withActions.has(n.id));
  const questions = open.filter((n) => !withActions.has(n.id));
  if (approvals.length) {
    const items = needsItems(approvals);
    groups.push({
      key: "approvals",
      kind: "approvals",
      severity: items.some((i) => i.ageMs > NEEDS_RED_MS) ? "red" : "amber",
      title: `${approvals.length} ${approvals.length === 1 ? "approval" : "approvals"} waiting`,
      items,
      action: { label: "Review", page: "needs" },
    });
  }
  if (questions.length) {
    const items = needsItems(questions);
    groups.push({
      key: "questions",
      kind: "questions",
      severity: items.some((i) => i.ageMs > NEEDS_RED_MS) ? "red" : "amber",
      title: `${questions.length} ${questions.length === 1 ? "question" : "questions"} for you`,
      items,
      action: { label: "Answer", page: "needs" },
    });
  }
  if (costly.length)
    groups.push({
      key: "costly",
      kind: "costly",
      severity: "amber",
      title: `${costly.length} costing far more than usual`,
      items: costly,
      action: { label: "Show active", page: "work", filter: { active: "1" } },
    });
  groups.sort((a, b) => (a.severity === b.severity ? b.items.length - a.items.length : a.severity === "red" ? -1 : 1));

  return { at: now, stages: [...GRID_STAGES], rows: [...grid.values()], totals, attention: groups };
}

// ───────────────────────── runs ─────────────────────────

export interface RunsFilter {
  pipeline?: string;
  /** Only calls made for this project's pipelines. */
  project?: string;
  worker?: string;
  model?: string;
  provider?: string;
  outcome?: "ok" | "error";
  workId?: number;
  limit?: number;
  /** Only calls with a smaller id (paging). */
  before?: number;
}

/** The ids of a project's pipelines. */
export const projectPipelines = (e: Engine, project: string) =>
  e.store
    .listConfig("pipeline")
    .filter((p) => p.project === project)
    .map((p) => p.id);

/**
 * The pipeline filter for a work list: one pipeline, a project's pipelines, or both (the pipeline
 * counts only when it belongs to the project). An empty `pipelines` list matches nothing.
 */
export function workScope(e: Engine, pipeline?: string, project?: string): { pipeline?: string; pipelines?: string[] } {
  if (!project) return { pipeline };
  const ids = projectPipelines(e, project);
  if (pipeline) return { pipelines: ids.includes(pipeline) ? [pipeline] : [] };
  return { pipelines: ids };
}

export function runsList(e: Engine, f: RunsFilter = {}): RunsList {
  const s = e.store;
  const where: string[] = [];
  const args: (string | number)[] = [];
  // Column names are fixed here; only values are parameters.
  const eq: [keyof RunsFilter, string][] = [
    ["pipeline", "c.pipeline"],
    ["worker", "c.worker"],
    ["model", "c.model"],
    ["provider", "c.provider"],
  ];
  for (const [k, col] of eq) {
    const v = f[k];
    if (typeof v === "string" && v) (where.push(`${col} = ?`), args.push(v));
  }
  if (typeof f.project === "string" && f.project) {
    const ids = projectPipelines(e, f.project);
    // The project it was in at the time; a call from before that was kept goes by the pipeline.
    where.push(ids.length ? `(c.project = ? OR (c.project IS NULL AND c.pipeline IN (${ids.map(() => "?").join(",")})))` : "c.project = ?");
    args.push(f.project, ...ids);
  }
  if (f.outcome === "ok") where.push("c.ok = 1");
  else if (f.outcome === "error") where.push("c.ok = 0");
  if (typeof f.workId === "number") (where.push("c.work_id = ?"), args.push(f.workId));
  if (typeof f.before === "number") (where.push("c.id < ?"), args.push(f.before));
  const limit = Math.min(Math.max(Number(f.limit) || 200, 1), 1000);
  const providers = new Map(s.listConfig("provider").map((p) => [p.id, p.name]));
  const calls = (
    s.db
      .prepare(`SELECT c.*, w.title AS workTitle FROM ai_calls c LEFT JOIN work w ON w.id = c.work_id ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY c.id DESC LIMIT ?`)
      .all(...args, limit) as unknown as AiCallRow[]
  ).map((c) => ({ ...c, providerName: providers.get(c.provider) ?? c.provider }));

  const workerNames = new Map<string, string>();
  // Steps running now: each branch's open step run, with what its AI calls have cost so far.
  const open = s.db
    .prepare("SELECT r.id, r.work_id, r.step, r.kind, r.started_at, w.title, w.pipeline FROM step_runs r JOIN work w ON w.id = r.work_id WHERE r.status = 'running' ORDER BY r.id")
    .all() as { id: number; work_id: number; step: string; kind: string; started_at: number; title: string; pipeline: string }[];
  const running = open
    .map((r) => {
      const sum = s.db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS cost, COUNT(*) AS n FROM ai_calls WHERE step_run = ?").get(r.id) as { cost: number; n: number };
      return { workId: r.work_id, title: r.title, pipeline: r.pipeline, stage: r.kind, worker: r.step, startedAt: r.started_at, costSoFar: sum.cost, calls: sum.n };
    })
    .filter((r) => (!f.pipeline || r.pipeline === f.pipeline) && (!f.worker || r.worker === f.worker || workerNames.get(f.worker) === r.worker));

  const distinct = (col: "pipeline" | "worker" | "model") =>
    (s.db.prepare(`SELECT DISTINCT ${col} AS v FROM ai_calls WHERE ${col} IS NOT NULL ORDER BY ${col}`).all() as { v: string }[]).map((r) => r.v);
  return { running, calls, options: { pipelines: distinct("pipeline"), workers: distinct("worker"), models: distinct("model") } };
}

// ───────────────────────── usage ─────────────────────────

const BY_COLUMNS: Record<UsageBy, "project" | "pipeline" | "worker" | "model" | "task" | "provider" | "failover"> = {
  project: "project",
  failover: "failover",
  pipeline: "pipeline",
  worker: "worker",
  model: "model",
  task: "task",
  provider: "provider",
};

interface UsageRow {
  at: number;
  /** The project's name: the pipeline's, or the one a call with no pipeline was made for. */
  project: string | null;
  pipeline: string | null;
  worker: string | null;
  model: string | null;
  task: string | null;
  provider: string;
  /** "failover for <provider>", or "normal routing". */
  failover: string;
  cost_usd: number | null;
  cost_source: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read: number | null;
  cache_write: number | null;
}

export interface UsageArgs {
  from: number;
  to: number;
  by?: UsageBy;
  stack?: "pipeline" | "model";
  /** "previous": the same length just before; or an explicit range; or none. */
  compare?: "previous" | { from: number; to: number } | null;
  /** The viewer's offset from UTC in minutes east (for day buckets), e.g. -300 for UTC-5. */
  tzOffsetMin?: number;
  /** Only this project: its pipelines' calls, and calls with no pipeline made for it. */
  project?: string;
  /** `true` adds each AI provider with its models (`UsageSummary.providers`). */
  providers?: boolean;
}

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const a = [...xs].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m]! : (a[m - 1]! + a[m]!) / 2;
};

export function usageSummary(e: Engine, a: UsageArgs): UsageSummary {
  const s = e.store;
  const from = Number(a.from);
  const to = Number(a.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new Error("A range (from < to, in ms) is needed.");
  const by = BY_COLUMNS[a.by ?? "pipeline"];
  if (!by) throw new Error("by is pipeline, worker, model, task, provider or failover.");
  const stack = a.stack === "model" ? "model" : "pipeline";

  const only = typeof a.project === "string" && a.project ? new Set(projectPipelines(e, a.project)) : null;
  const pipelineProject = new Map(s.listConfig("pipeline").map((p) => [p.id, p.project]));
  const projectNames = new Map(s.listConfig("project").map((p) => [p.id, p.name]));
  const rowsIn = (f: number, t: number) =>
    (s.db
      .prepare("SELECT at, project, pipeline, worker, model, task, provider, CASE WHEN failover_from IS NULL THEN 'normal routing' ELSE 'failover for ' || failover_from END AS failover, cost_usd, cost_source, input_tokens, output_tokens, cache_read, cache_write FROM ai_calls WHERE at >= ? AND at < ? ORDER BY at")
      .all(f, t) as unknown as UsageRow[])
      .map((r) => ({ ...r, project: r.project ?? (r.pipeline ? pipelineProject.get(r.pipeline) : null) ?? null }))
      .filter((r) => !only || r.project === a.project)
      // Shown by name; a project since removed counts as none.
      .map((r) => ({ ...r, project: (r.project && projectNames.get(r.project)) || null }));
  const tokens = (r: UsageRow) => (r.input_tokens ?? 0) + (r.output_tokens ?? 0) + (r.cache_read ?? 0) + (r.cache_write ?? 0);
  const totalsOf = (rows: UsageRow[], f: number, t: number): UsageTotals => {
    const known = rows.filter((r) => r.cost_usd !== null);
    const cost = known.reduce((x, r) => x + r.cost_usd!, 0);
    // Items finished in the range (by when they finished), and everything it cost to run them,
    // including calls made before the range began.
    const done = s.db
      .prepare(
        "SELECT COUNT(*) AS n, COALESCE(SUM((SELECT SUM(cost_usd) FROM ai_calls c WHERE c.work_id = w.id)), 0) AS cost FROM work w WHERE w.stage = 'done' AND w.updated_at >= ? AND w.updated_at < ?" + (only ? (only.size ? ` AND w.pipeline IN (${[...only].map(() => "?").join(",")})` : " AND 0") : ""),
      )
      .get(f, t, ...(only ?? [])) as { n: number; cost: number };
    const completed = done.n;
    return {
      cost,
      apiEquivalent: known.filter((r) => r.cost_source === "api-equivalent").reduce((x, r) => x + r.cost_usd!, 0),
      unknownCost: rows.length - known.length,
      tokens: rows.reduce((x, r) => x + tokens(r), 0),
      inputTokens: rows.reduce((x, r) => x + (r.input_tokens ?? 0), 0),
      outputTokens: rows.reduce((x, r) => x + (r.output_tokens ?? 0), 0),
      runs: rows.length,
      avgCost: known.length ? cost / known.length : 0,
      medianCost: median(known.map((r) => r.cost_usd!)),
      completed,
      costPerCompleted: completed ? done.cost / completed : null,
    };
  };

  const rows = rowsIn(from, to);
  let compare: UsageSummary["compare"] = null;
  let compareRows: UsageRow[] | null = null;
  if (a.compare === "previous") {
    compareRows = rowsIn(from - (to - from), from);
    compare = { from: from - (to - from), to: from, totals: totalsOf(compareRows, from - (to - from), from) };
  } else if (a.compare && typeof a.compare === "object" && Number(a.compare.to) > Number(a.compare.from)) {
    const cf = Number(a.compare.from);
    const ct = Number(a.compare.to);
    compareRows = rowsIn(cf, ct);
    compare = { from: cf, to: ct, totals: totalsOf(compareRows, cf, ct) };
  }

  // ── cost over time, stacked ──
  const bucket: "hour" | "day" = to - from <= 2 * DAY ? "hour" : "day";
  const size = bucket === "hour" ? HOUR : DAY;
  const tz = (Number(a.tzOffsetMin) || 0) * 60_000;
  const startOf = (t: number) => Math.floor((t + tz) / size) * size - tz;
  /** Cost per bucket and key: the six costliest keys, and the rest folded into "other". */
  const seriesOf = (rs: UsageRow[], keyOf: (r: UsageRow) => string): UsageSummary["series"] => {
    const keyTotals = new Map<string, number>();
    for (const r of rs) keyTotals.set(keyOf(r), (keyTotals.get(keyOf(r)) ?? 0) + (r.cost_usd ?? 0));
    const ranked = [...keyTotals.entries()].sort((x, y) => y[1] - x[1]).map(([k]) => k);
    const top = new Set(ranked.slice(0, 6));
    const keys = [...ranked.slice(0, 6), ...(ranked.length > 6 ? ["other"] : [])];
    const points: UsageSummary["series"]["points"] = [];
    const index = new Map<number, Record<string, number>>();
    const maxBuckets = 400;
    for (let t = startOf(from), i = 0; t < to && i < maxBuckets; t += size, i++) {
      const values: Record<string, number> = {};
      points.push({ start: t, values });
      index.set(t, values);
    }
    for (const r of rs) {
      const v = index.get(startOf(r.at));
      if (!v || r.cost_usd === null) continue;
      const k = top.has(keyOf(r)) ? keyOf(r) : "other";
      v[k] = (v[k] ?? 0) + r.cost_usd;
    }
    return { bucket, keys, points };
  };

  // ── breakdown ──
  // Rows are grouped the same way for the range and for the one it is compared with.
  const groupBy = <K>(rs: UsageRow[], keyOf: (r: UsageRow) => K) => {
    const groups = new Map<K, UsageRow[]>();
    for (const r of rs) {
      const k = keyOf(r);
      const g = groups.get(k);
      if (g) g.push(r);
      else groups.set(k, [r]);
    }
    return groups;
  };
  /** A group's figures. `before`: the same group in the comparison range; null when not comparing. */
  const figures = (rs: UsageRow[], before: { rows: UsageRow[] | undefined } | null): UsageFigures => {
    const known = rs.filter((r) => r.cost_usd !== null);
    const cost = known.reduce((x, r) => x + r.cost_usd!, 0);
    const row: UsageFigures = {
      cost,
      apiEquivalent: known.filter((r) => r.cost_source === "api-equivalent").reduce((x, r) => x + r.cost_usd!, 0),
      unknownCost: rs.length - known.length,
      tokens: rs.reduce((x, r) => x + tokens(r), 0),
      runs: rs.length,
      avgCost: known.length ? cost / known.length : 0,
    };
    if (!before) return row;
    if (!before.rows) return { ...row, prev: null };
    const p = figures(before.rows, null);
    return { ...row, prev: { cost: p.cost, runs: p.runs, avgCost: p.avgCost } };
  };
  const byCost = (x: UsageFigures, y: UsageFigures) => y.cost - x.cost || y.runs - x.runs;

  // A provider's name; with its id when another has the same name, or when it's no longer configured.
  const configured = s.listConfig("provider");
  const providerLabel = (id: string) => {
    const p = configured.find((x) => x.id === id);
    if (!p) return `${id} (removed)`;
    return configured.some((x) => x.id !== id && x.name === p.name) ? `${p.name} (${id})` : p.name;
  };

  const breakdownKey = (r: UsageRow) => r[by] ?? (by === "project" ? "No project" : "(none)");
  const prevGroups = compareRows ? groupBy(compareRows, breakdownKey) : null;
  const breakdown = [...groupBy(rows, breakdownKey).entries()]
    .map(([key, rs]) => ({ key, ...(by === "provider" ? { label: providerLabel(key) } : {}), ...figures(rs, prevGroups && { rows: prevGroups.get(key) }) }))
    .sort(byCost);

  // ── AI providers, each with its models ──
  const providerReport = (): NonNullable<UsageSummary["providers"]> => {
    const providerOf = (r: UsageRow) => r.provider;
    const modelOf = (r: UsageRow) => r.model || null;
    const before = compareRows ? groupBy(compareRows, providerOf) : null;
    const list = [...groupBy(rows, providerOf).entries()]
      .map(([key, rs]): ProviderUsage => {
        const beforeModels = before ? groupBy(before.get(key) ?? [], modelOf) : null;
        const models = [...groupBy(rs, modelOf).entries()]
          .map(([model, ms]) => ({ model, ...figures(ms, beforeModels && { rows: beforeModels.get(model) }) }))
          .sort((x, y) => byCost(x, y) || (x.model ?? "").localeCompare(y.model ?? ""));
        return { key, label: providerLabel(key), ...figures(rs, before && { rows: before.get(key) }), models };
      })
      .sort((x, y) => byCost(x, y) || x.label.localeCompare(y.label));
    return { series: seriesOf(rows, providerOf), rows: list };
  };

  return {
    from,
    to,
    totals: totalsOf(rows, from, to),
    compare,
    series: seriesOf(rows, (r) => r[stack] ?? "(none)"),
    breakdown,
    ...(a.providers === true ? { providers: providerReport() } : {}),
  };
}

// ───────────────────────── API usage ─────────────────────────

export interface ApiUsageArgs {
  from: number;
  to: number;
  by?: ApiBy;
  stack?: "connection" | "pipeline";
  compare?: "previous" | { from: number; to: number } | null;
  tzOffsetMin?: number;
  /** Only this project's pipelines. Calls with no pipeline are left out. */
  project?: string;
}

const API_BYS: ApiBy[] = ["connection", "type", "tool", "pipeline", "step", "project", "kind", "access", "outcome"];

interface ApiRow {
  at: number;
  connector: string;
  tool: string;
  access: string;
  kind: string;
  pipeline: string | null;
  step: string | null;
  /** How many calls, failures and total ms this row stands for (1 for a tool call). */
  n: number;
  failed: number;
  ms: number;
  /** Tool calls have their own time; counted rows only an average. */
  exact: boolean;
}

/**
 * Connection API calls over a range: tool calls from `tool_calls`, plus trigger checks and blocker
 * lookups from the hourly `api_counts`. Never reads input, result or error text. Counted rows sit at
 * the start of their UTC hour, so for time zones off a whole hour a day bucket can be off by up to 30
 * minutes for them; their 90th percentile is not known, so it covers tool calls only.
 */
export function apiUsage(e: Engine, a: ApiUsageArgs): ApiUsage {
  const s = e.store;
  const from = Number(a.from);
  const to = Number(a.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new Error("A range (from < to, in ms) is needed.");
  const by: ApiBy = a.by ?? "connection";
  if (!API_BYS.includes(by)) throw new Error(`by is ${API_BYS.join(", ")}.`);
  if (a.stack !== undefined && a.stack !== "connection" && a.stack !== "pipeline") throw new Error("stack is connection or pipeline.");
  const stack = a.stack ?? "connection";

  const only = typeof a.project === "string" && a.project ? new Set(projectPipelines(e, a.project)) : null;
  const connectors = new Map(s.listConfig("connector").map((c) => [c.id, c]));
  const pipelineProject = new Map(s.listConfig("pipeline").map((p) => [p.id, p.project]));
  const projectNames = new Map(s.listConfig("project").map((p) => [p.id, p.name]));

  const rowsIn = (f: number, t: number): ApiRow[] => {
    const calls = (
      s.db
        .prepare(
          "SELECT t.at, t.connector, t.tool, t.access, t.ok, t.duration_ms, COALESCE(r.pipeline, w.pipeline) AS pipeline, r.step FROM tool_calls t LEFT JOIN step_runs r ON r.id = t.step_run LEFT JOIN work w ON w.id = t.work_id WHERE t.at >= ? AND t.at < ?",
        )
        .all(f, t) as { at: number; connector: string; tool: string; access: string; ok: number; duration_ms: number | null; pipeline: string | null; step: string | null }[]
    ).map<ApiRow>((r) => ({
      at: r.at,
      connector: r.connector,
      tool: r.tool,
      access: r.access === "write" ? "write" : "read",
      kind: r.tool === "blockers" ? "Blocker lookup" : "Tool call",
      pipeline: r.pipeline,
      step: r.step,
      n: 1,
      failed: r.ok ? 0 : 1,
      ms: r.duration_ms ?? 0,
      exact: true,
    }));
    const counted = (
      s.db
        .prepare("SELECT hour, connector, pipeline, trigger, kind, calls, failed, ms_total FROM api_counts WHERE hour >= ? AND hour < ?")
        .all(Math.floor(f / HOUR) * HOUR, t) as { hour: number; connector: string; pipeline: string; trigger: string; kind: string; calls: number; failed: number; ms_total: number }[]
    ).map<ApiRow>((r) => ({
      at: Math.max(r.hour, f),
      connector: r.connector,
      tool: r.kind === "poll" ? "poll" : "blockers",
      access: "read",
      kind: r.kind === "poll" ? "Trigger check" : "Blocker lookup",
      pipeline: r.pipeline || null,
      step: r.trigger ? `trigger: ${r.trigger}` : null,
      n: r.calls,
      failed: r.failed,
      ms: r.ms_total,
      exact: false,
    }));
    return [...calls, ...counted].filter((r) => !only || (r.pipeline !== null && only.has(r.pipeline)));
  };

  const totalsOf = (rows: ApiRow[]): ApiTotals => {
    let calls = 0, failed = 0, reads = 0, writes = 0, polls = 0, ms = 0;
    const times: number[] = [];
    for (const r of rows) {
      calls += r.n;
      failed += r.failed;
      ms += r.ms;
      if (r.access === "write") writes += r.n;
      else reads += r.n;
      if (r.kind === "Trigger check") polls += r.n;
      if (r.exact) times.push(r.ms);
    }
    times.sort((x, y) => x - y);
    return { calls, failed, reads, writes, polls, avgMs: calls ? ms / calls : 0, p90Ms: times.length ? pct(times, 0.9) : 0 };
  };

  const rows = rowsIn(from, to);
  let compare: ApiUsage["compare"] = null;
  let compareRows: ApiRow[] | null = null;
  if (a.compare === "previous") {
    compareRows = rowsIn(from - (to - from), from);
    compare = { from: from - (to - from), to: from, totals: totalsOf(compareRows) };
  } else if (a.compare && typeof a.compare === "object" && Number(a.compare.to) > Number(a.compare.from)) {
    const cf = Number(a.compare.from);
    const ct = Number(a.compare.to);
    compareRows = rowsIn(cf, ct);
    compare = { from: cf, to: ct, totals: totalsOf(compareRows) };
  }

  const keyOf = (r: ApiRow, what: ApiBy): string => {
    switch (what) {
      case "connection": return r.connector;
      case "type": return connectors.get(r.connector)?.type ?? "(removed)";
      case "tool": return r.tool;
      case "pipeline": return r.pipeline ?? "No pipeline";
      case "step": return r.step ?? "(none)";
      case "project": return (r.pipeline && projectNames.get(pipelineProject.get(r.pipeline) ?? "")) || "No project";
      case "kind": return r.kind;
      case "access": return r.access;
      case "outcome": return r.failed ? "failed" : "ok";
    }
  };

  // ── calls over time, stacked ──
  const bucket: "hour" | "day" = to - from <= 2 * DAY ? "hour" : "day";
  const size = bucket === "hour" ? HOUR : DAY;
  const tz = (Number(a.tzOffsetMin) || 0) * 60_000;
  const startOf = (t: number) => Math.floor((t + tz) / size) * size - tz;
  const keyTotals = new Map<string, number>();
  for (const r of rows) keyTotals.set(keyOf(r, stack), (keyTotals.get(keyOf(r, stack)) ?? 0) + r.n);
  const ranked = [...keyTotals.entries()].sort((x, y) => y[1] - x[1]).map(([k]) => k);
  const top = new Set(ranked.slice(0, 6));
  const keys = [...ranked.slice(0, 6), ...(ranked.length > 6 ? ["other"] : [])];
  const points: ApiUsage["series"]["points"] = [];
  const index = new Map<number, ApiUsage["series"]["points"][number]>();
  for (let t = startOf(from), i = 0; t < to && i < 400; t += size, i++) {
    const p = { start: t, values: {}, failed: 0 };
    points.push(p);
    index.set(t, p);
  }
  for (const r of rows) {
    const p = index.get(startOf(r.at));
    if (!p) continue;
    const k0 = keyOf(r, stack);
    const k = top.has(k0) ? k0 : "other";
    p.values[k] = (p.values[k] ?? 0) + r.n;
    p.failed += r.failed;
  }

  // ── breakdown ──
  // The range and the one it is compared with are grouped the same way, including the outcome split.
  const groupRows = (rs0: ApiRow[]) => {
    const groups = new Map<string, ApiRow[]>();
    const add = (k: string, r: ApiRow) => groups.set(k, [...(groups.get(k) ?? []), r]);
    for (const r of rs0) {
      // A counted row can hold both outcomes: split it into its ok and failed calls, sharing its time.
      if (by === "outcome" && !r.exact) {
        const okN = r.n - r.failed;
        const per = r.n ? r.ms / r.n : 0;
        if (okN > 0) add("ok", { ...r, n: okN, failed: 0, ms: per * okN });
        if (r.failed > 0) add("failed", { ...r, n: r.failed, ms: per * r.failed });
        continue;
      }
      add(keyOf(r, by), r);
    }
    return groups;
  };
  const prevGroups = compareRows ? groupRows(compareRows) : null;
  const labelOf = (k: string) => {
    if (by === "connection") return connectors.get(k)?.name ?? `${k} (removed)`;
    if (by === "pipeline") return k === "No pipeline" ? k : (s.getConfig("pipeline", k)?.name ?? k);
    return k;
  };
  const breakdown = [...groupRows(rows).entries()]
    .map(([key, rs]) => {
      const t = totalsOf(rs);
      const row = { key, label: labelOf(key), calls: t.calls, failed: t.failed, reads: t.reads, writes: t.writes, avgMs: t.avgMs, p90Ms: t.p90Ms };
      if (!prevGroups) return row;
      const pr = prevGroups.get(key);
      if (!pr) return { ...row, prev: null };
      const pt = totalsOf(pr);
      return { ...row, prev: { calls: pt.calls, failed: pt.failed, avgMs: pt.avgMs } };
    })
    .sort((x, y) => y.calls - x.calls || x.label.localeCompare(y.label));

  return { from, to, totals: totalsOf(rows), compare, series: { bucket, keys, points }, breakdown };
}

// ───────────────────────── project summary ─────────────────────────

/**
 * What was done in a project: items that finished in [from, to) (by when they finished), those still
 * active, open needs, AI cost and calls in the range (the Spend rule), and the log's counts.
 * Reads `work` directly, not `workGrid`, which only keeps recent rows.
 */
export function projectSummary(e: Engine, project: string, from = 0, to = e.now() + 1): ProjectSummary {
  const s = e.store;
  const pipelines = s.listConfig("pipeline").filter((p) => p.project === project);
  const names = new Map(pipelines.map((p) => [p.id, p.name]));
  const ids = pipelines.map((p) => p.id);
  const marks = ids.map(() => "?").join(",");
  const rows = ids.length
    ? (s.db.prepare(`SELECT id, title, pipeline, stage, created_at, updated_at, origin_connector, origin_ref, origin_url, origin_data FROM work WHERE pipeline IN (${marks})`).all(...ids) as { id: number; title: string; pipeline: string; stage: string; created_at: number; updated_at: number; origin_connector: string; origin_ref: string; origin_url: string | null; origin_data: string | null }[])
    : [];
  const inRange = (w: { updated_at: number }) => w.updated_at >= from && w.updated_at < to;
  const empty = () => ({ done: 0, failed: 0, active: 0, cost: 0, times: [] as number[] });
  const by = new Map(ids.map((id) => [id, empty()]));
  const total = empty();
  let cancelled = 0;
  for (const w of rows) {
    const b = by.get(w.pipeline)!;
    if (w.stage === "done" || w.stage === "failed" || w.stage === "cancelled") {
      if (!inRange(w)) continue;
      if (w.stage === "cancelled") cancelled++;
      else {
        b[w.stage]++;
        total[w.stage]++;
        if (w.stage === "done") {
          b.times.push(w.updated_at - w.created_at);
          total.times.push(w.updated_at - w.created_at);
        }
      }
    } else {
      b.active++;
      total.active++;
    }
  }

  const mine = new Set(ids);
  const needsYou = s.listNeeds({ open: true }).filter((n) => {
    const w = s.work(n.work_id);
    return !!w && mine.has(w.pipeline);
  }).length;

  const pipelineProject = new Map(s.listConfig("pipeline").map((p) => [p.id, p.project]));
  const calls = s.db.prepare("SELECT pipeline, project, cost_usd FROM ai_calls WHERE at >= ? AND at < ?").all(from, to) as { pipeline: string | null; project: string | null; cost_usd: number | null }[];
  let costUsd = 0;
  let aiCalls = 0;
  for (const c of calls) {
    if ((c.project ?? (c.pipeline ? pipelineProject.get(c.pipeline) : null)) !== project) continue;
    aiCalls++;
    costUsd += c.cost_usd ?? 0;
    if (c.pipeline && by.has(c.pipeline)) by.get(c.pipeline)!.cost += c.cost_usd ?? 0;
  }

  const log = s.db
    .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(level IN ('warning','error')), 0) AS bad FROM project_log WHERE project = ? AND at >= ? AND at < ?")
    .get(project, from, to) as { n: number; bad: number };

  const recent = rows
    .filter((w) => (w.stage === "done" || w.stage === "failed") && inRange(w))
    .sort((a, b) => b.updated_at - a.updated_at || b.id - a.id)
    .slice(0, 20)
    .map((w) => ({ id: w.id, title: w.title, pipeline: w.pipeline, pipelineName: names.get(w.pipeline) ?? w.pipeline, stage: w.stage as "done" | "failed", at: w.updated_at, ref: itemRef({ connector: w.origin_connector, ref: w.origin_ref, url: w.origin_url, data: safeJson(w.origin_data) }) }));

  const med = (xs: number[]) => (xs.length ? median(xs) : null);
  return {
    from,
    to,
    totals: {
      done: total.done,
      failed: total.failed,
      cancelled,
      active: total.active,
      needsYou,
      successRate: total.done + total.failed ? total.done / (total.done + total.failed) : null,
      medianDoneMs: med(total.times),
      costUsd,
      aiCalls,
      logCount: log.n,
      logWarnings: Number(log.bad),
    },
    byPipeline: pipelines
      .map((p) => {
        const b = by.get(p.id)!;
        return { pipeline: p.id, name: p.name, done: b.done, failed: b.failed, active: b.active, costUsd: b.cost, medianDoneMs: med(b.times) };
      })
      .sort((a, b) => b.done + b.failed + b.active - (a.done + a.failed + a.active) || a.name.localeCompare(b.name)),
    recent,
  };
}

export function fmtAge(ms: number) {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}
