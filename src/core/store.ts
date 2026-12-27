import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Answer, Link, WorkResult, WorkView } from "../sdk/index.js";
import { CONFIG_KINDS, type ConfigKind } from "./config.js";
import { createOwnWrites } from "./own-writes.js";
import { ProgramTrust, approveExisting } from "./program-trust.js";
import { migrateTemplates } from "./template-upgrade.js";
import { maskOf, type Mask } from "../shared/mask.js";

/**
 * The work store. One SQLite file, opened by the engine host only. Every stage change is one
 * transaction (item, timeline, stage times, lease), so a crash never leaves half a move.
 */

export type Stage =
  | "running"
  | "intake"
  | "triaging"
  | "ready"
  | "waiting"
  | "building"
  | "verifying"
  | "delivering"
  | "monitoring"
  | "needs_you"
  | "done"
  | "failed"
  | "cancelled";

/** Whether the owner checks the work by hand before delivery, and why (decided once per item). */
export interface VerifyState {
  required: boolean;
  reason: string;
  checklist?: string[];
}
export const verifyOf = (w: { verify: string | null }): VerifyState | null => (w.verify ? (JSON.parse(w.verify) as VerifyState) : null);

export const FINAL: ReadonlySet<string> = new Set(["done", "failed", "cancelled"]);

export const MIGRATIONS: (string | ((db: DatabaseSync) => void))[] = [
  // 1: the core.
  `
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE config (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (kind, id));
  CREATE TABLE work (
    id INTEGER PRIMARY KEY,
    pipeline TEXT NOT NULL,
    origin_connector TEXT NOT NULL,
    origin_ref TEXT NOT NULL,
    origin_url TEXT,
    origin_data TEXT,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    type TEXT,
    target TEXT,
    payload TEXT,
    stage TEXT NOT NULL,
    resume_stage TEXT,
    triage_worker TEXT,
    builder TEXT,
    outlet TEXT,
    monitor TEXT,
    result TEXT,
    outcome TEXT,
    rework TEXT,
    links TEXT NOT NULL DEFAULT '[]',
    attempts INTEGER NOT NULL DEFAULT 0,
    not_before INTEGER,
    reason TEXT,
    force INTEGER NOT NULL DEFAULT 0,
    cleaned INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    stage_since INTEGER NOT NULL
  );
  CREATE INDEX work_stage ON work (stage);
  CREATE TABLE timeline (id INTEGER PRIMARY KEY, work_id INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, data TEXT);
  CREATE INDEX timeline_work ON timeline (work_id);
  CREATE TABLE stage_events (id INTEGER PRIMARY KEY, work_id INTEGER NOT NULL, pipeline TEXT NOT NULL, stage TEXT NOT NULL, entered_at INTEGER NOT NULL, left_at INTEGER, waiting_on_you INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX stage_events_work ON stage_events (work_id);
  CREATE TABLE leases (work_id INTEGER PRIMARY KEY, token TEXT NOT NULL, stage TEXT NOT NULL, worker TEXT NOT NULL, started_at INTEGER NOT NULL);
  CREATE TABLE needs (
    id INTEGER PRIMARY KEY, work_id INTEGER NOT NULL, stage TEXT NOT NULL, worker TEXT NOT NULL,
    question TEXT NOT NULL, choices TEXT, status TEXT NOT NULL, answer TEXT, consumed INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, resolved_at INTEGER
  );
  CREATE INDEX needs_work ON needs (work_id);
  CREATE TABLE actions (
    id INTEGER PRIMARY KEY, needs_id INTEGER NOT NULL, idx INTEGER NOT NULL, connector TEXT NOT NULL, tool TEXT NOT NULL,
    input TEXT NOT NULL, summary TEXT NOT NULL, link TEXT, status TEXT NOT NULL, result TEXT, error TEXT
  );
  CREATE TABLE seen (pipeline TEXT NOT NULL, connector TEXT NOT NULL, ref TEXT NOT NULL, version TEXT, work_id INTEGER, PRIMARY KEY (pipeline, connector, ref));
  CREATE TABLE intake_state (pipeline TEXT NOT NULL, idx INTEGER NOT NULL, cursor TEXT, last_poll INTEGER, PRIMARY KEY (pipeline, idx));
  CREATE TABLE item_state (work_id INTEGER NOT NULL, worker TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (work_id, worker, key));
  CREATE TABLE ai_calls (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, provider TEXT NOT NULL, model TEXT, task TEXT, reason TEXT,
    pipeline TEXT, worker TEXT, stage TEXT, work_id INTEGER, session_id TEXT,
    input_tokens INTEGER, output_tokens INTEGER, cache_read INTEGER, cache_write INTEGER, images INTEGER,
    duration_ms INTEGER, cost_usd REAL, cost_source TEXT, ok INTEGER NOT NULL, error TEXT
  );
  CREATE INDEX ai_calls_at ON ai_calls (at);
  CREATE TABLE module_trust (name TEXT NOT NULL, hash TEXT NOT NULL, approved_at INTEGER NOT NULL, PRIMARY KEY (name, hash));
  `,
  // 2: the owner's manual check (Verify): whether it's needed and why, as JSON.
  `
  ALTER TABLE work ADD COLUMN verify TEXT;
  `,
  // 3: a raised cost ceiling for one item (budgets).
  `
  ALTER TABLE work ADD COLUMN budget_usd REAL;
  CREATE INDEX IF NOT EXISTS ai_calls_at ON ai_calls (at);
  `,
  // 4: calls that went to a failover provider, and which provider they stood in for.
  `
  ALTER TABLE ai_calls ADD COLUMN failover_from TEXT;
  CREATE INDEX IF NOT EXISTS ai_calls_session ON ai_calls (session_id);
  `,
  // 5: prompt version history, and which versions each AI call used.
  `
  CREATE TABLE prompt_versions (worker TEXT NOT NULL, key TEXT NOT NULL, version INTEGER NOT NULL, hash TEXT NOT NULL, text TEXT NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (worker, key, version));
  ALTER TABLE ai_calls ADD COLUMN prompts TEXT;
  `,
  // 6: the project a call with no pipeline was made for (the Assistant, the designer, script writing).
  `
  ALTER TABLE ai_calls ADD COLUMN project TEXT;
  `,
  // 7: pipelines as graphs. The old pipelines and workers are kept, renamed, but no longer run.
  // An item (work row) runs as branches through its pipeline's graph version; every step run, AI
  // call and tool call is logged in full.
  `
  UPDATE config SET kind = 'legacy-' || kind WHERE kind IN ('pipeline', 'worker');
  ALTER TABLE work ADD COLUMN graph_version INTEGER;
  ALTER TABLE work ADD COLUMN fields TEXT;
  ALTER TABLE work ADD COLUMN trigger TEXT;
  ALTER TABLE work ADD COLUMN visits TEXT;
  CREATE TABLE graph_versions (pipeline TEXT NOT NULL, version INTEGER NOT NULL, hash TEXT NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (pipeline, version));
  CREATE TABLE branches (
    id INTEGER PRIMARY KEY, work_id INTEGER NOT NULL, step TEXT NOT NULL, via TEXT, status TEXT NOT NULL,
    not_before INTEGER, attempts INTEGER NOT NULL DEFAULT 0, reason TEXT, token TEXT, released INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX branches_work ON branches (work_id);
  CREATE INDEX branches_status ON branches (status);
  CREATE TABLE step_runs (
    id INTEGER PRIMARY KEY, work_id INTEGER NOT NULL, branch_id INTEGER, pipeline TEXT NOT NULL, step TEXT NOT NULL, kind TEXT NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 1, graph_version INTEGER, started_at INTEGER NOT NULL, ended_at INTEGER, status TEXT NOT NULL,
    output TEXT, input TEXT, result TEXT, error TEXT, cost_usd REAL
  );
  CREATE INDEX step_runs_work ON step_runs (work_id);
  CREATE INDEX step_runs_step ON step_runs (pipeline, step, started_at);
  ALTER TABLE ai_calls ADD COLUMN step_run INTEGER;
  CREATE TABLE ai_logs (call_id INTEGER PRIMARY KEY, at INTEGER NOT NULL, request TEXT, response TEXT);
  CREATE TABLE tool_calls (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, work_id INTEGER, step_run INTEGER, connector TEXT NOT NULL, tool TEXT NOT NULL,
    access TEXT, input TEXT, result TEXT, ok INTEGER NOT NULL, error TEXT, duration_ms INTEGER
  );
  CREATE INDEX tool_calls_work ON tool_calls (work_id);
  CREATE TABLE trigger_state (pipeline TEXT NOT NULL, trigger TEXT NOT NULL, cursor TEXT, last_poll INTEGER, PRIMARY KEY (pipeline, trigger));
  CREATE TABLE trigger_keys (pipeline TEXT NOT NULL, trigger TEXT NOT NULL, key TEXT NOT NULL, work_id INTEGER, fired_at INTEGER NOT NULL, PRIMARY KEY (pipeline, trigger, key));
  CREATE TABLE created_refs (pipeline TEXT NOT NULL, connector TEXT NOT NULL, ref TEXT NOT NULL, work_id INTEGER, PRIMARY KEY (pipeline, connector, ref));
  `,
  // 8: the Assistant's saved conversations (its History), as the panel shows them.
  `
  CREATE TABLE assistant_sessions (
    id INTEGER PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    archived_at INTEGER, entries TEXT NOT NULL, history TEXT NOT NULL
  );
  `,
  // 9: the step kind "triage" is now "decision" (saved pipelines, presets, pinned versions, runs).
  `
  UPDATE config SET data = replace(data, '"kind":"triage"', '"kind":"decision"') WHERE kind IN ('pipeline', 'preset');
  UPDATE graph_versions SET data = replace(data, '"kind":"triage"', '"kind":"decision"');
  UPDATE step_runs SET kind = 'decision' WHERE kind = 'triage';
  `,
  // 10: re-entry. Which trigger took each seen item, how many complete polls in a row it has been
  // missing from, and whether it has left the trigger's search; and what each trigger's search was
  // when it last marked items as left.
  `
  ALTER TABLE seen ADD COLUMN trigger TEXT;
  ALTER TABLE seen ADD COLUMN missing INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE seen ADD COLUMN left_at INTEGER;
  UPDATE seen SET trigger = (SELECT w.trigger FROM work w WHERE w.id = seen.work_id) WHERE work_id IS NOT NULL AND work_id > 0;
  CREATE INDEX seen_trigger ON seen (pipeline, connector, trigger);
  ALTER TABLE trigger_state ADD COLUMN scope TEXT;
  `,
  // 11: whether an item counts toward its pipeline's "Most items at once" (maxItems).
  `
  ALTER TABLE work ADD COLUMN slot INTEGER NOT NULL DEFAULT 0;
  UPDATE work SET slot = 1 WHERE stage = 'running' AND EXISTS (SELECT 1 FROM step_runs r WHERE r.work_id = work.id);
  `,
  // 12: pipeline versions major.minor.build. The build is the existing graph_versions.version.
  // Calls record the version their run used.
  `
  ALTER TABLE graph_versions ADD COLUMN major INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE graph_versions ADD COLUMN minor INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE graph_versions ADD COLUMN content_hash TEXT;
  ALTER TABLE graph_versions ADD COLUMN source TEXT NOT NULL DEFAULT 'migrated';
  ALTER TABLE graph_versions ADD COLUMN note TEXT;
  ALTER TABLE ai_calls ADD COLUMN graph_version INTEGER;
  ALTER TABLE tool_calls ADD COLUMN graph_version INTEGER;
  UPDATE ai_calls SET graph_version = COALESCE((SELECT r.graph_version FROM step_runs r WHERE r.id = ai_calls.step_run),
                                               (SELECT w.graph_version FROM work w WHERE w.id = ai_calls.work_id))
   WHERE step_run IS NOT NULL OR work_id IS NOT NULL;
  UPDATE tool_calls SET graph_version = COALESCE((SELECT r.graph_version FROM step_runs r WHERE r.id = tool_calls.step_run),
                                                 (SELECT w.graph_version FROM work w WHERE w.id = tool_calls.work_id));
  CREATE INDEX IF NOT EXISTS graph_versions_hash ON graph_versions(pipeline, hash);
  `,
  // 13: public repos. How much an item's source text was trusted when it was taken in (trusted,
  // labelled, approved, untrusted; NULL: not checked, or taken before this), and when a person's OK
  // (or a trusted person's label) vouched for it. Whether a trigger's last check searched a public repo.
  `
  ALTER TABLE work ADD COLUMN trust TEXT;
  ALTER TABLE work ADD COLUMN approved_at INTEGER;
  ALTER TABLE trigger_state ADD COLUMN public INTEGER;
  `,
  // 14: blocked items. A JSON list of the open blockers an item was marked with (Mark blocked; "[]"
  // once they're all closed and it waits to run again; NULL: not blocked), and when they were last read.
  `
  ALTER TABLE seen ADD COLUMN blocked_by TEXT;
  ALTER TABLE seen ADD COLUMN blocked_checked INTEGER;
  `,
  // 15: the project log. Entries written by "Write to the project log" steps (and `ns project log-write`).
  `
  CREATE TABLE project_log (
    id INTEGER PRIMARY KEY, project TEXT NOT NULL, at INTEGER NOT NULL, level TEXT NOT NULL,
    title TEXT, text TEXT NOT NULL, pipeline TEXT, work_id INTEGER, step TEXT, step_run INTEGER, test INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX project_log_at ON project_log (project, at);
  `,
  // 16: project icons (PNG, JPEG, WebP or SVG bytes), kept apart from the project's settings.
  `
  CREATE TABLE project_icons (project TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL, updated_at INTEGER NOT NULL);
  `,
  // 17: API usage. Trigger checks and blocker lookups kept as hourly counters (tool calls are already
  // in tool_calls), and an index on tool_calls.at for the range queries.
  `
  CREATE INDEX IF NOT EXISTS tool_calls_at ON tool_calls (at);
  CREATE TABLE api_counts (
    hour INTEGER NOT NULL,
    connector TEXT NOT NULL,
    pipeline TEXT NOT NULL DEFAULT '',
    trigger TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL,
    calls INTEGER NOT NULL DEFAULT 0,
    failed INTEGER NOT NULL DEFAULT 0,
    ms_total INTEGER NOT NULL DEFAULT 0,
    ms_max INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (hour, connector, pipeline, trigger, kind)
  );
  `,
  // 18: templates are written {{field}}, not {field}: saved pipelines, presets, versions and the owner's notice.
  migrateTemplates,
  // 19: a question also asked on the item's source (a comment on the GitHub issue): NeedsSource as JSON. NULL: asked only here.
  `
  ALTER TABLE needs ADD COLUMN source TEXT;
  `,
  // 20: the untouched sample behind a build made from one, for the next upgrade to compare with (the
  // build itself can hold the owner's kept edits). JSON; '': not known; NULL: a build from before this.
  `
  ALTER TABLE graph_versions ADD COLUMN sample_base TEXT;
  `,
  // 21: the programs connections may start, approved by the owner. Those already set up count as approved.
  approveExisting,
  // 22: running inside the app (a module with a connector or provider) is its own approval, stored as
  // full:<hash>. Trusting a module used to cover both.
  `
  INSERT OR IGNORE INTO module_trust (name, hash, approved_at) SELECT name, 'full:' || hash, approved_at FROM module_trust;
  `,
  // 23: what Night Shift wrote and for whom, for the trust gate; it was read from the logs, which are cleared.
  createOwnWrites,
  // 24: test items are marked, not told by their ref (a file may be called test-plan.md). Indexes for the
  // lookups made after every step and every check, which read whole tables.
  `
  ALTER TABLE work ADD COLUMN test INTEGER NOT NULL DEFAULT 0;
  UPDATE work SET test = 1 WHERE title LIKE '[test] %' AND origin_ref GLOB 'test-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]';
  CREATE INDEX work_pipeline ON work (pipeline, stage);
  CREATE INDEX work_origin ON work (origin_connector, origin_ref);
  CREATE INDEX needs_status ON needs (status);
  CREATE INDEX ai_calls_step ON ai_calls (step_run);
  CREATE INDEX ai_calls_work ON ai_calls (work_id);
  CREATE INDEX tool_calls_step ON tool_calls (step_run);
  CREATE INDEX step_runs_branch ON step_runs (branch_id);
  CREATE INDEX ai_logs_at ON ai_logs (at);
  UPDATE ai_calls SET project = (SELECT json_extract(c.data, '$.project') FROM config c WHERE c.kind = 'pipeline' AND c.id = ai_calls.pipeline)
    WHERE pipeline IS NOT NULL AND project IS NULL;
  `,
];

/** Complete polls in a row an item must be missing from before it counts as having left the search. */
export const LEFT_AFTER = 2;

/** One saved version of a worker's prompt. `source` is "app" or "file:<path>". */
export interface PromptVersion {
  version: number;
  hash: string;
  text: string;
  source: string;
  at: number;
}
/** The prompt key for a builder's verify rule (it lives on the worker, not the module config). */
export const VERIFY_PROMPT = "verify.when";

export function migrate(db: DatabaseSync): number {
  db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema'").get() as { value: string } | undefined;
  let v = row ? Number(row.value) : 0;
  // Written by a newer version, whose tables this one doesn't know: using it could lose what they hold.
  if (v > MIGRATIONS.length) throw new Error(`This Night Shift is older than its data (data version ${v}, this app knows ${MIGRATIONS.length}). Install the latest version; nothing was changed.`);
  while (v < MIGRATIONS.length) {
    tx(db, () => {
      const m = MIGRATIONS[v]!;
      if (typeof m === "string") db.exec(m);
      else m(db);
      v++;
      db.prepare("INSERT INTO meta (key, value) VALUES ('schema', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(v));
    });
  }
  return v;
}

const depth = new WeakMap<DatabaseSync, number>();
/** Runs `fn` in a transaction; nested calls join the outer one. */
export function tx<T>(db: DatabaseSync, fn: () => T): T {
  const d = depth.get(db) ?? 0;
  if (d > 0) {
    depth.set(db, d + 1);
    try {
      return fn();
    } finally {
      depth.set(db, d);
    }
  }
  db.exec("BEGIN IMMEDIATE");
  depth.set(db, 1);
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  } finally {
    depth.set(db, 0);
  }
}

const j = (v: unknown) => (v === undefined ? null : JSON.stringify(v));

let masked: { size: number; of: Set<string>; mask: Mask } | null = null;

/** Replaces any known secret value in a logged value with [secret], in each form it may be written in (see mask.ts). */
export function scrub<T>(v: T): T {
  const known = Store.secretValues;
  if (!known.size) return v;
  if (masked?.of !== known || masked.size !== known.size) masked = { size: known.size, of: known, mask: maskOf([...known].filter((x) => x.length >= 6)) };
  const { mask } = masked;
  const go = (x: unknown): unknown => {
    if (typeof x === "string") return mask.text(x);
    if (Array.isArray(x)) return x.map(go);
    if (x && typeof x === "object" && !(x instanceof Date)) return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, go(y)]));
    return x;
  };
  return go(v) as T;
}
const p = <T>(s: unknown, fallback: T): T => (typeof s === "string" ? (JSON.parse(s) as T) : fallback);

export interface WorkRow {
  id: number;
  /** Graph items: the pipeline version the run is pinned to (null for items from before graphs). */
  graph_version: number | null;
  /** Graph items: the item's fields, as JSON. */
  fields: string | null;
  /** Graph items: the trigger that made it. */
  trigger: string | null;
  /** Graph items: how many times each step ran, as JSON. */
  visits: string | null;
  pipeline: string;
  origin_connector: string;
  origin_ref: string;
  /** 1 for an item made with Run a test item. */
  test: number;
  origin_url: string | null;
  origin_data: string | null;
  title: string;
  description: string;
  type: string | null;
  target: string | null;
  payload: string | null;
  stage: Stage;
  resume_stage: Stage | null;
  triage_worker: string | null;
  builder: string | null;
  outlet: string | null;
  monitor: string | null;
  result: string | null;
  outcome: string | null;
  rework: string | null;
  /** JSON {@link VerifyState}: whether the owner checks this work by hand, and why. */
  verify: string | null;
  budget_usd: number | null;
  links: string;
  attempts: number;
  not_before: number | null;
  reason: string | null;
  force: number;
  /** 1 while it counts toward its pipeline's `maxItems`: from a step starting until it waits only on the owner, or ends. */
  slot: number;
  cleaned: number;
  /** How much its source text was trusted when taken in: trusted, labelled, approved, untrusted; null when not checked (or taken before the check existed). */
  trust: "trusted" | "labelled" | "approved" | "untrusted" | null;
  /** When a person's OK, or a trusted person's label, vouched for it. */
  approved_at: number | null;
  created_at: number;
  updated_at: number;
  stage_since: number;
}

export interface NeedsRow {
  id: number;
  work_id: number;
  stage: Stage;
  worker: string;
  question: string;
  choices: string | null;
  status: "open" | "answered" | "approved" | "rejected" | "failed" | "withdrawn";
  answer: string | null;
  consumed: number;
  created_at: number;
  resolved_at: number | null;
  source: string | null;
}

/** A question that is also asked on the item's source: what was posted there, and what still has to be. */
export interface NeedsSource {
  /** The comment that asks, once it's posted. */
  ref?: string;
  url?: string;
  /** The last reply looked at. */
  after?: string;
  /** An answer given in the app, still to be posted there. */
  echo?: string;
  /** Marks in the posts that were tried, kept until each is known to be there: the next try looks for it first. */
  posting?: { question?: string; answer?: string };
  /** Why posting or reading last failed. */
  error?: string;
}

export interface ActionRow {
  id: number;
  needs_id: number;
  idx: number;
  connector: string;
  tool: string;
  input: string;
  summary: string;
  link: string | null;
  status: "pending" | "executing" | "done" | "failed";
  result: string | null;
  error: string | null;
}

/** One entry of a project's log. */
export interface ProjectLogRow {
  id: number;
  project: string;
  at: number;
  level: string;
  title: string | null;
  text: string;
  pipeline: string | null;
  workId: number | null;
  step: string | null;
  stepRun: number | null;
  test: boolean;
}

export class Store {
  /** Called after every stage move (for push topics). */
  onMove: (id: number, stage: Stage, from: Stage) => void = () => {};
  onConfig: (kind: ConfigKind, id: string) => void = () => {};
  /** The prompt keys of a worker module (set by the engine from its registry). */
  promptKeys: (module: string) => string[] = () => [];

  constructor(
    readonly db: DatabaseSync,
    private readonly now: () => number,
  ) {
    migrate(db);
  }

  tx<T>(fn: () => T): T {
    return tx(this.db, fn);
  }

  // ── settings ──
  setting<T>(key: string, fallback: T): T {
    const r = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return r ? (JSON.parse(r.value) as T) : fallback;
  }
  setSetting(key: string, value: unknown) {
    this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
  }

  // ── config ──
  listConfig<K extends ConfigKind>(kind: K): ReturnType<(typeof CONFIG_KINDS)[K]["parse"]>[] {
    const rows = this.db.prepare("SELECT data FROM config WHERE kind = ? ORDER BY id").all(kind) as { data: string }[];
    return rows.map((r) => CONFIG_KINDS[kind].parse(JSON.parse(r.data))) as any;
  }
  getConfig<K extends ConfigKind>(kind: K, id: string): ReturnType<(typeof CONFIG_KINDS)[K]["parse"]> | undefined {
    const r = this.db.prepare("SELECT data FROM config WHERE kind = ? AND id = ?").get(kind, id) as { data: string } | undefined;
    return r ? (CONFIG_KINDS[kind].parse(JSON.parse(r.data)) as any) : undefined;
  }
  /** When it was last saved, ms since 1970. */
  configSavedAt(kind: ConfigKind, id: string): number {
    const r = this.db.prepare("SELECT updated_at FROM config WHERE kind = ? AND id = ?").get(kind, id) as { updated_at: string } | undefined;
    return r ? Date.parse(r.updated_at) || 0 : 0;
  }
  putConfig(kind: ConfigKind, value: { id: string } & Record<string, unknown>) {
    this.db
      .prepare("INSERT INTO config (kind, id, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at")
      .run(kind, value.id, JSON.stringify(value), new Date(this.now()).toISOString());
    this.onConfig(kind, value.id);
  }

  /** The version number for this text, saving it as a new version if it differs from the latest. */
  notePrompt(worker: string, key: string, text: string, source: string): number {
    const hash = createHash("sha256").update(text).digest("hex").slice(0, 12);
    const last = this.db.prepare("SELECT version, hash, source FROM prompt_versions WHERE worker = ? AND key = ? ORDER BY version DESC LIMIT 1").get(worker, key) as
      | { version: number; hash: string; source: string }
      | undefined;
    if (last && last.hash === hash && last.source === source) return last.version;
    const version = (last?.version ?? 0) + 1;
    this.db.prepare("INSERT INTO prompt_versions (worker, key, version, hash, text, source, at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(worker, key, version, hash, text, source, this.now());
    return version;
  }
  /** A worker's prompt versions, newest first. */
  promptHistory(worker: string, key: string): PromptVersion[] {
    return this.db.prepare("SELECT version, hash, text, source, at FROM prompt_versions WHERE worker = ? AND key = ? ORDER BY version DESC").all(worker, key) as unknown as PromptVersion[];
  }
  deleteConfig(kind: ConfigKind, id: string) {
    const gone = Number(this.db.prepare("DELETE FROM config WHERE kind = ? AND id = ?").run(kind, id).changes) > 0;
    if (gone) this.onConfig(kind, id);
    return gone;
  }

  // ── project log ──
  addProjectLog(r: { project: string; level: string; title?: string | null; text: string; pipeline?: string | null; workId?: number | null; step?: string | null; stepRun?: number | null; test?: boolean }): number {
    const res = this.db
      .prepare("INSERT INTO project_log (project, at, level, title, text, pipeline, work_id, step, step_run, test) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(r.project, this.now(), r.level, r.title ?? null, r.text, r.pipeline ?? null, r.workId ?? null, r.step ?? null, r.stepRun ?? null, r.test ? 1 : 0);
    return Number(res.lastInsertRowid);
  }
  /** A project's log entries, newest first; `before` is an entry id to page from. */
  projectLog(o: { project: string; before?: number; limit: number; level?: string; pipeline?: string; q?: string }): ProjectLogRow[] {
    const where = ["project = ?"];
    const args: (string | number)[] = [o.project];
    if (o.before) (where.push("id < ?"), args.push(o.before));
    if (o.level) (where.push("level = ?"), args.push(o.level));
    if (o.pipeline) (where.push("pipeline = ?"), args.push(o.pipeline));
    if (o.q) {
      const like = `%${o.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push("(title LIKE ? ESCAPE '\\' OR text LIKE ? ESCAPE '\\')");
      args.push(like, like);
    }
    const rows = this.db.prepare(`SELECT * FROM project_log WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`).all(...args, o.limit) as unknown as {
      id: number; project: string; at: number; level: string; title: string | null; text: string; pipeline: string | null; work_id: number | null; step: string | null; step_run: number | null; test: number;
    }[];
    return rows.map((r) => ({ id: r.id, project: r.project, at: r.at, level: r.level, title: r.title, text: r.text, pipeline: r.pipeline, workId: r.work_id, step: r.step, stepRun: r.step_run, test: !!r.test }));
  }
  deleteProjectLog(project: string): number {
    return Number(this.db.prepare("DELETE FROM project_log WHERE project = ?").run(project).changes);
  }
  // ── project icons ──
  getProjectIcon(id: string): { mime: string; bytes: Uint8Array } | undefined {
    const r = this.db.prepare("SELECT mime, data FROM project_icons WHERE project = ?").get(id) as { mime: string; data: Uint8Array } | undefined;
    return r ? { mime: r.mime, bytes: new Uint8Array(r.data) } : undefined;
  }
  listProjectIcons(): { project: string; mime: string; bytes: Uint8Array }[] {
    const rows = this.db.prepare("SELECT project, mime, data FROM project_icons ORDER BY project").all() as unknown as { project: string; mime: string; data: Uint8Array }[];
    return rows.map((r) => ({ project: r.project, mime: r.mime, bytes: new Uint8Array(r.data) }));
  }
  /** Saves an icon. Callers fire `onConfig` themselves, so a dry run stays quiet. */
  setProjectIcon(id: string, mime: string, bytes: Uint8Array) {
    this.db
      .prepare("INSERT INTO project_icons (project, mime, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(project) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at")
      .run(id, mime, bytes, Date.now());
  }
  deleteProjectIcon(id: string): boolean {
    return Number(this.db.prepare("DELETE FROM project_icons WHERE project = ?").run(id).changes) > 0;
  }
  /** Drops entries older than `days` (0: keeps all). */
  pruneProjectLog(days: number, now: number): number {
    if (!(days > 0)) return 0;
    return Number(this.db.prepare("DELETE FROM project_log WHERE at < ?").run(now - days * 86_400_000).changes);
  }

  // ── work ──
  createWork(w: { pipeline: string; origin: { connector: string; ref: string; url?: string; data?: unknown }; title: string; description?: string; triageWorker: string }): number {
    return this.tx(() => {
      const now = this.now();
      const r = this.db
        .prepare(
          `INSERT INTO work (pipeline, origin_connector, origin_ref, origin_url, origin_data, title, description, stage, triage_worker, links, created_at, updated_at, stage_since)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'intake', ?, ?, ?, ?, ?)`,
        )
        .run(
          w.pipeline,
          w.origin.connector,
          w.origin.ref,
          w.origin.url ?? null,
          j(w.origin.data),
          w.title,
          w.description ?? "",
          w.triageWorker,
          JSON.stringify([{ connector: w.origin.connector, ref: w.origin.ref, url: w.origin.url, title: w.title, role: "origin" } satisfies Link]),
          now,
          now,
          now,
        );
      const id = Number(r.lastInsertRowid);
      this.db.prepare("INSERT INTO stage_events (work_id, pipeline, stage, entered_at) VALUES (?, ?, 'intake', ?)").run(id, w.pipeline, now);
      this.event(id, "intake", `Taken in from ${w.origin.connector}: ${w.title}`);
      return id;
    });
  }

  work(id: number): WorkRow | undefined {
    return this.db.prepare("SELECT * FROM work WHERE id = ?").get(id) as WorkRow | undefined;
  }

  listWork(f: { pipeline?: string; pipelines?: string[]; stage?: string; active?: boolean; limit?: number; ref?: string } = {}): WorkRow[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (f.ref) {
      // Every comparison below is on lowercased columns.
      const v = f.ref.toLowerCase();
      const digits = /^\d+$/.test(v);
      // The same rules as refStringMatches, on a column expression; every value is a bound parameter.
      const tests = (col: string, tag: string | null) => {
        const parts = [`lower(${col}) = ?`];
        const a: string[] = [v];
        if (digits) (parts.push(`lower(substr(${col}, -length(?) - 1)) IN ('#' || ?, '!' || ?)`), a.push(v, v, v));
        if (tag) (parts.push(`lower(${tag}) = ?`), a.push(v));
        return { sql: parts.join(" OR "), a };
      };
      const o = tests("origin_ref", "CASE WHEN json_valid(origin_data) THEN json_extract(origin_data, '$.tag') END");
      const l = tests("json_extract(CASE WHEN json_valid(l.value) THEN l.value ELSE '{}' END, '$.ref')", null);
      where.push(
        `((${o.sql}) OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(links) THEN links ELSE '[]' END) l WHERE ${l.sql}))`,
      );
      args.push(...o.a, ...l.a);
    }
    if (f.pipeline) (where.push("pipeline = ?"), args.push(f.pipeline));
    if (f.pipelines) {
      if (!f.pipelines.length) return [];
      where.push(`pipeline IN (${f.pipelines.map(() => "?").join(",")})`);
      args.push(...f.pipelines);
    }
    if (f.stage) (where.push("stage = ?"), args.push(f.stage));
    if (f.active) where.push("stage NOT IN ('done','failed','cancelled')");
    const sql = `SELECT * FROM work ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id ${f.active ? "ASC" : "DESC"} LIMIT ?`;
    return this.db.prepare(sql).all(...args, f.limit ?? 500) as unknown as WorkRow[];
  }

  /** Items of these pipelines that ended since `since`, latest first (test items aside). */
  endedSince(pipelines: string[], since: number): WorkRow[] {
    if (!pipelines.length) return [];
    return this.db
      .prepare(`SELECT * FROM work WHERE pipeline IN (${pipelines.map(() => "?").join(",")}) AND test = 0 AND stage IN ('done','failed','cancelled') AND stage_since >= ? ORDER BY stage_since DESC, id DESC`)
      .all(...pipelines, since) as unknown as WorkRow[];
  }

  /** Fields to change with a stage move. */
  update(id: number, set: Partial<Omit<WorkRow, "id">>) {
    const keys = Object.keys(set);
    if (!keys.length) return;
    const vals = keys.map((k) => (set as any)[k] as string | number | null);
    this.db.prepare(`UPDATE work SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...vals, this.now(), id);
  }

  /** Moves the work to another stage: closes the stage's time record and opens the next. */
  move(id: number, to: Stage, set: Partial<Omit<WorkRow, "id" | "stage">> = {}, note?: string) {
    const from = this.work(id)!.stage;
    this.tx(() => {
      const w = this.work(id)!;
      const now = this.now();
      if (w.stage !== to) {
        this.db.prepare("UPDATE stage_events SET left_at = ? WHERE work_id = ? AND left_at IS NULL").run(now, id);
        if (!FINAL.has(to))
          this.db.prepare("INSERT INTO stage_events (work_id, pipeline, stage, entered_at, waiting_on_you) VALUES (?, ?, ?, ?, ?)").run(id, w.pipeline, to, now, to === "needs_you" || to === "verifying" ? 1 : 0);
        this.update(id, { ...set, stage: to, stage_since: now } as any);
      } else this.update(id, set);
      if (note) this.event(id, to, note);
    });
    this.onMove(id, to, from);
  }

  event(workId: number, kind: string, text: string, data?: unknown) {
    this.db.prepare("INSERT INTO timeline (work_id, at, kind, text, data) VALUES (?, ?, ?, ?, ?)").run(workId, this.now(), kind, scrub(text), j(scrub(data)));
  }
  timeline(workId: number) {
    return (this.db.prepare("SELECT at, kind, text, data FROM timeline WHERE work_id = ? ORDER BY id").all(workId) as any[]).map((r) => ({
      ...r,
      data: p(r.data, undefined),
    }));
  }
  stageEvents(workId: number) {
    return this.db.prepare("SELECT stage, entered_at, left_at, waiting_on_you FROM stage_events WHERE work_id = ? ORDER BY id").all(workId);
  }

  view(w: WorkRow): WorkView {
    return {
      id: w.id,
      pipeline: w.pipeline,
      stage: w.stage,
      title: w.title,
      description: w.description,
      type: w.type,
      target: w.target,
      payload: p(w.payload, null),
      origin: { connector: w.origin_connector, ref: w.origin_ref, url: w.origin_url ?? undefined, data: p(w.origin_data, undefined) },
      links: p<Link[]>(w.links, []),
      result: p<WorkResult | null>(w.result, null),
      rework: w.rework,
      verify: verifyOf(w)?.required ? { reason: verifyOf(w)!.reason } : null,
      ...(w.graph_version != null ? { fields: p<Record<string, unknown>>(w.fields, {}), trigger: w.trigger, graphVersion: w.graph_version } : {}),
    };
  }

  /** Adds a link; returns its index, or undefined when it was already there. */
  addLink(id: number, link: Link): number | undefined {
    const w = this.work(id)!;
    const links = p<Link[]>(w.links, []);
    // The same thing recorded twice (a step run again) stays one link.
    if (links.some((l) => l.connector === link.connector && l.ref === link.ref && l.role === link.role)) return undefined;
    links.push(link);
    this.update(id, { links: JSON.stringify(links) });
    return links.length - 1;
  }

  /** Changes a recorded link's undo input (a shared branch's creator pushed again). */
  setLinkUndoInput(id: number, index: number, input: Record<string, unknown>) {
    const links = p<Link[]>(this.work(id)!.links, []);
    const l = links[index];
    if (!l?.undo) return;
    links[index] = { ...l, undo: { ...l.undo, input } };
    this.update(id, { links: JSON.stringify(links) });
  }

  /** Marks a created link as undone (cancel). */
  markUndone(id: number, index: number) {
    const links = p<Link[]>(this.work(id)!.links, []);
    if (links[index]) links[index] = { ...links[index]!, undone: true };
    this.update(id, { links: JSON.stringify(links) });
  }

  // ── leases: one running step per item; the token makes late outcomes harmless ──
  lease(workId: number, token: string, stage: Stage, worker: string) {
    this.db.prepare("INSERT INTO leases (work_id, token, stage, worker, started_at) VALUES (?, ?, ?, ?, ?)").run(workId, token, stage, worker, this.now());
  }
  leaseOf(workId: number) {
    return this.db.prepare("SELECT * FROM leases WHERE work_id = ?").get(workId) as { token: string; stage: Stage; worker: string; started_at: number } | undefined;
  }
  dropLease(workId: number) {
    this.db.prepare("DELETE FROM leases WHERE work_id = ?").run(workId);
  }
  leases() {
    return this.db.prepare("SELECT * FROM leases").all() as { work_id: number; token: string; stage: Stage; worker: string }[];
  }

  /** How many of a pipeline's items are being worked on (test items aside). */
  itemsInProgress(pipeline: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM work WHERE pipeline = ? AND slot = 1 AND test = 0").get(pipeline) as { n: number }).n;
  }
  /** How many of a pipeline's items could go on but are waiting for a place (test items aside). */
  itemsWaiting(pipeline: string): number {
    return (
      this.db
        .prepare("SELECT COUNT(*) AS n FROM work w WHERE w.pipeline = ? AND w.slot = 0 AND w.test = 0 AND EXISTS (SELECT 1 FROM branches b WHERE b.work_id = w.id AND b.status = 'ready')")
        .get(pipeline) as { n: number }
    ).n;
  }
  /** Titles of the items a trigger made since `sinceMs`, newest first (test items left out). */
  recentTitles(pipeline: string, trigger: string, sinceMs: number, limit: number): string[] {
    const rows = this.db
      .prepare("SELECT title FROM work WHERE pipeline = ? AND trigger = ? AND created_at >= ? AND test = 0 ORDER BY id DESC LIMIT ?")
      .all(pipeline, trigger, sinceMs, limit) as { title: string }[];
    return rows.map((r) => r.title);
  }
  /** Items with a branch ready to run that haven't run any step yet. */
  unstarted(): Set<number> {
    const rows = this.db.prepare("SELECT DISTINCT b.work_id AS id FROM branches b WHERE b.status = 'ready' AND NOT EXISTS (SELECT 1 FROM step_runs r WHERE r.work_id = b.work_id)").all() as { id: number }[];
    return new Set(rows.map((r) => r.id));
  }

  // ── needs you ──
  addNeeds(workId: number, stage: Stage, worker: string, question: string, choices: string[] | undefined, actions: { connector: string; tool: string; input: unknown; summary: string; link?: unknown }[]) {
    return this.tx(() => {
      const r = this.db
        .prepare("INSERT INTO needs (work_id, stage, worker, question, choices, status, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?)")
        .run(workId, stage, worker, String(scrub(question)), j(choices), this.now());
      const id = Number(r.lastInsertRowid);
      actions.forEach((a, i) =>
        // Its input stays as it is: it's what runs when you approve.
        this.db
          .prepare("INSERT INTO actions (needs_id, idx, connector, tool, input, summary, link, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')")
          .run(id, i, a.connector, a.tool, JSON.stringify(a.input ?? {}), String(scrub(a.summary)), j(a.link)),
      );
      return id;
    });
  }
  needsSource(id: number): NeedsSource | null {
    const r = this.db.prepare("SELECT source FROM needs WHERE id = ?").get(id) as { source: string | null } | undefined;
    return r?.source ? (JSON.parse(r.source) as NeedsSource) : null;
  }
  setNeedsSource(id: number, source: NeedsSource) {
    this.db.prepare("UPDATE needs SET source = ? WHERE id = ?").run(JSON.stringify(source), id);
  }
  /** Questions with something to do on their source: open ones, and answers still to be posted there. */
  needsOnSource(): NeedsRow[] {
    return this.db.prepare("SELECT * FROM needs WHERE source IS NOT NULL AND (status = 'open' OR (status = 'answered' AND json_extract(source, '$.echo') IS NOT NULL)) ORDER BY id").all() as unknown as NeedsRow[];
  }
  needs(id: number) {
    return this.db.prepare("SELECT * FROM needs WHERE id = ?").get(id) as NeedsRow | undefined;
  }
  listNeeds(f: { open?: boolean; workId?: number } = {}): NeedsRow[] {
    const where: string[] = [];
    const args: number[] = [];
    if (f.open) where.push("status = 'open'");
    if (f.workId) (where.push("work_id = ?"), args.push(f.workId));
    return this.db.prepare(`SELECT * FROM needs ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id`).all(...args) as unknown as NeedsRow[];
  }
  actions(needsId: number): ActionRow[] {
    return this.db.prepare("SELECT * FROM actions WHERE needs_id = ? ORDER BY idx").all(needsId) as unknown as ActionRow[];
  }
  setAction(id: number, status: ActionRow["status"], result?: unknown, error?: string) {
    this.db.prepare("UPDATE actions SET status = ?, result = ?, error = ? WHERE id = ?").run(status, j(result), error ?? null, id);
  }
  resolveNeeds(id: number, status: NeedsRow["status"], answer: Omit<Answer, "id" | "question"> & { via?: { by: string; at: number; url?: string } }) {
    this.db.prepare("UPDATE needs SET status = ?, answer = ?, resolved_at = ? WHERE id = ?").run(status, JSON.stringify(answer), this.now(), id);
  }
  /** Answers for this stage that the step hasn't completed with yet. */
  answers(workId: number, stage: Stage): Answer[] {
    const rows = this.db
      .prepare("SELECT * FROM needs WHERE work_id = ? AND stage = ? AND consumed = 0 AND status IN ('answered','approved','rejected') ORDER BY id")
      .all(workId, stage) as unknown as NeedsRow[];
    return rows.map((r) => ({ id: r.id, question: r.question, ...p<object>(r.answer, {}) }));
  }
  consumeNeeds(id: number) {
    this.db.prepare("UPDATE needs SET consumed = 1 WHERE id = ?").run(id);
  }
  consumeAnswers(workId: number, stage: Stage) {
    this.db.prepare("UPDATE needs SET consumed = 1 WHERE work_id = ? AND stage = ? AND consumed = 0 AND status <> 'open'").run(workId, stage);
  }
  withdrawNeeds(workId: number) {
    this.db.prepare("UPDATE needs SET status = 'withdrawn', resolved_at = ? WHERE work_id = ? AND status = 'open'").run(this.now(), workId);
  }

  /** Withdraws the open needs of one branch. */
  withdrawBranchNeeds(workId: number, branchId: number) {
    this.db.prepare("UPDATE needs SET status = 'withdrawn', resolved_at = ? WHERE work_id = ? AND status = 'open' AND stage = ?").run(this.now(), workId, `branch:${branchId}`);
  }

  // ── intake bookkeeping ──
  /** Whether another pipeline has made an item from this source item (test items aside). */
  takenElsewhere(pipeline: string, connector: string, ref: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM work WHERE origin_connector = ? AND origin_ref = ? AND pipeline != ? AND test = 0 LIMIT 1").get(connector, ref, pipeline);
  }
  seen(pipeline: string, connector: string, ref: string) {
    return this.db.prepare("SELECT version, work_id, trigger, left_at, blocked_by, blocked_checked FROM seen WHERE pipeline = ? AND connector = ? AND ref = ?").get(pipeline, connector, ref) as
      | { version: string | null; work_id: number | null; trigger: string | null; left_at: number | null; blocked_by: string | null; blocked_checked: number | null }
      | undefined;
  }
  /**
   * Marks an item as taken (by `trigger`, when a trigger made an item from it). It is in the search
   * now, so it hasn't left. Leaving out `trigger` keeps the one already recorded.
   */
  markSeen(pipeline: string, connector: string, ref: string, version: string | null, workId: number, trigger?: string) {
    this.db
      .prepare(
        "INSERT INTO seen (pipeline, connector, ref, version, work_id, trigger, missing, left_at) VALUES (?, ?, ?, ?, ?, ?, 0, NULL) ON CONFLICT DO UPDATE SET version = excluded.version, work_id = excluded.work_id, trigger = COALESCE(excluded.trigger, seen.trigger), missing = 0, left_at = NULL, blocked_by = CASE WHEN excluded.work_id = seen.work_id THEN seen.blocked_by ELSE NULL END, blocked_checked = CASE WHEN excluded.work_id = seen.work_id THEN seen.blocked_checked ELSE NULL END",
      )
      .run(pipeline, connector, ref, version, workId, trigger ?? null);
  }
  /** Marks the item `workId` made as blocked by `refs` (open blockers). False when the item isn't the one this source item points at. */
  markBlocked(pipeline: string, connector: string, ref: string, workId: number, refs: string[], at: number): boolean {
    return this.db.prepare("UPDATE seen SET blocked_by = ?, blocked_checked = ? WHERE pipeline = ? AND connector = ? AND ref = ? AND work_id = ?").run(JSON.stringify(refs), at, pipeline, connector, ref, workId).changes > 0;
  }
  /** After a lookup that found it still blocked (`refs`), or failed (`refs` as they were). Only while it is still marked. */
  setBlockedChecked(workId: number, refs: string[], at: number) {
    this.db.prepare("UPDATE seen SET blocked_by = ?, blocked_checked = ? WHERE work_id = ? AND blocked_by IS NOT NULL").run(JSON.stringify(refs), at, workId);
  }
  /** After a lookup that found every blocker closed: it waits to run again. Only while it is still marked. */
  noteUnblocked(workId: number, at: number) {
    this.db.prepare("UPDATE seen SET blocked_by = '[]', blocked_checked = ? WHERE work_id = ? AND blocked_by IS NOT NULL").run(at, workId);
  }
  /** Takes the marker off (the item was cancelled). */
  clearBlocked(workId: number) {
    this.db.prepare("UPDATE seen SET blocked_by = NULL, blocked_checked = NULL WHERE work_id = ?").run(workId);
  }
  /** Marked items among `refs` that `trigger` took, with their item's stage (null: gone). */
  blockedAmong(pipeline: string, connector: string, trigger: string, refs: string[]) {
    if (!refs.length) return [];
    const q = this.db.prepare(
      "SELECT s.ref, s.work_id, s.blocked_by, s.blocked_checked, w.stage FROM seen s LEFT JOIN work w ON w.id = s.work_id WHERE s.pipeline = ? AND s.connector = ? AND s.trigger = ? AND s.ref = ? AND s.blocked_by IS NOT NULL",
    );
    const out: { ref: string; work_id: number; blocked_by: string; blocked_checked: number | null; stage: Stage | null }[] = [];
    for (const r of refs) {
      const row = q.get(pipeline, connector, trigger, r) as (typeof out)[number] | undefined;
      if (row) out.push(row);
    }
    return out;
  }
  /** Drops the record that `workId` was made from this source item, so the pipeline's next check takes it in as new. False when the record points at another item. */
  forgetSeen(pipeline: string, connector: string, ref: string, workId: number): boolean {
    return this.db.prepare("DELETE FROM seen WHERE pipeline = ? AND connector = ? AND ref = ? AND work_id = ?").run(pipeline, connector, ref, workId).changes > 0;
  }
  /** An item that left and came back, and isn't run again: it's in the search again. */
  markBack(pipeline: string, connector: string, ref: string) {
    this.db.prepare("UPDATE seen SET missing = 0, left_at = NULL WHERE pipeline = ? AND connector = ? AND ref = ?").run(pipeline, connector, ref);
  }
  /**
   * After a complete poll of a trigger: the items it took that the poll didn't return are missing
   * once more (and have left after {@link LEFT_AFTER} polls in a row); those it did return aren't.
   * Only items whose item has ended count: one still running may take itself out of the search
   * (removing its own label) and put itself back, and mustn't start itself again.
   * Returns the refs that left with this poll.
   */
  noteMissing(pipeline: string, connector: string, trigger: string, present: Set<string>): string[] {
    const rows = this.db
      .prepare("SELECT s.ref, s.missing, s.left_at, w.stage FROM seen s LEFT JOIN work w ON w.id = s.work_id WHERE s.pipeline = ? AND s.connector = ? AND s.trigger = ?")
      .all(pipeline, connector, trigger) as { ref: string; missing: number; left_at: number | null; stage: Stage | null }[];
    const set = this.db.prepare("UPDATE seen SET missing = ?, left_at = ? WHERE pipeline = ? AND connector = ? AND ref = ?");
    const left: string[] = [];
    this.tx(() => {
      for (const r of rows) {
        if (r.stage && !FINAL.has(r.stage)) {
          if (r.missing) set.run(0, r.left_at, pipeline, connector, r.ref);
          continue;
        }
        if (present.has(r.ref)) {
          if (r.missing && r.left_at === null) set.run(0, null, pipeline, connector, r.ref);
          continue;
        }
        if (r.left_at !== null) continue;
        const missing = r.missing + 1;
        const leftNow = missing >= LEFT_AFTER;
        set.run(missing, leftNow ? this.now() : null, pipeline, connector, r.ref);
        if (leftNow) left.push(r.ref);
      }
    });
    return left;
  }
  /** A trigger's search changed: nothing it took counts as missing or gone under the old one. */
  forgetLeft(pipeline: string, trigger: string) {
    this.db.prepare("UPDATE seen SET missing = 0, left_at = NULL WHERE pipeline = ? AND trigger = ?").run(pipeline, trigger);
  }
  intakeState(pipeline: string, idx: number) {
    return (this.db.prepare("SELECT cursor, last_poll FROM intake_state WHERE pipeline = ? AND idx = ?").get(pipeline, idx) as { cursor: string | null; last_poll: number | null } | undefined) ?? {
      cursor: null,
      last_poll: null,
    };
  }
  setIntakeState(pipeline: string, idx: number, cursor: string | null, lastPoll: number) {
    this.db
      .prepare("INSERT INTO intake_state (pipeline, idx, cursor, last_poll) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET cursor = excluded.cursor, last_poll = excluded.last_poll")
      .run(pipeline, idx, cursor, lastPoll);
  }

  // ── per-item worker state ──
  getState(workId: number, worker: string, key: string): unknown {
    const r = this.db.prepare("SELECT value FROM item_state WHERE work_id = ? AND worker = ? AND key = ?").get(workId, worker, key) as { value: string } | undefined;
    return r ? JSON.parse(r.value) : undefined;
  }
  allState(workId: number, worker: string): Record<string, unknown> {
    const rows = this.db.prepare("SELECT key, value FROM item_state WHERE work_id = ? AND worker = ?").all(workId, worker) as { key: string; value: string }[];
    return Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value)]));
  }
  delState(workId: number, worker: string, key: string) {
    this.db.prepare("DELETE FROM item_state WHERE work_id = ? AND worker = ? AND key = ?").run(workId, worker, key);
  }
  setState(workId: number, worker: string, key: string, value: unknown) {
    this.db
      .prepare("INSERT INTO item_state (work_id, worker, key, value) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET value = excluded.value")
      .run(workId, worker, key, JSON.stringify(value ?? null));
  }

  // ── AI usage ──
  recordAi(r: {
    kind: string;
    provider: string;
    model?: string;
    task?: string;
    reason?: string;
    pipeline?: string;
    /** For a call with no pipeline: the project it was made for. A pipeline's calls follow the pipeline. */
    project?: string;
    worker?: string;
    stage?: string;
    workId?: number;
    sessionId?: string;
    usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; images?: number; costUsd?: number; costSource?: string };
    durationMs: number;
    ok: boolean;
    error?: string;
    failoverFrom?: string;
    /** Prompt versions the call's worker used, e.g. {"instructions": "v3"}. */
    prompts?: Record<string, string>;
    /** The step run the call was made for. */
    stepRun?: number;
    /** The full request and response, kept for `retention.logDays`. */
    request?: unknown;
    response?: unknown;
  }): number {
    const u = r.usage ?? {};
    const res = this.db
      .prepare(
        `INSERT INTO ai_calls (at, kind, provider, model, task, reason, pipeline, worker, stage, work_id, session_id, input_tokens, output_tokens, cache_read, cache_write, images, duration_ms, cost_usd, cost_source, ok, error, failover_from, prompts, project, step_run, graph_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
           COALESCE(?, (SELECT json_extract(c.data, '$.project') FROM config c WHERE c.kind = 'pipeline' AND c.id = ?)), ?,
           COALESCE((SELECT r.graph_version FROM step_runs r WHERE r.id = ?), (SELECT w.graph_version FROM work w WHERE w.id = ?)))`,
      )
      .run(
        this.now(),
        r.kind,
        r.provider,
        r.model ?? null,
        r.task ?? null,
        r.reason ?? null,
        r.pipeline ?? null,
        r.worker ?? null,
        r.stage ?? null,
        r.workId ?? null,
        r.sessionId ?? null,
        u.inputTokens ?? null,
        u.outputTokens ?? null,
        u.cacheReadTokens ?? null,
        u.cacheWriteTokens ?? null,
        u.images ?? null,
        r.durationMs,
        u.costUsd ?? null,
        u.costSource ?? (u.costUsd === undefined ? "unknown" : "vendor"),
        r.ok ? 1 : 0,
        r.error === undefined ? null : (scrub(r.error) as string),
        r.failoverFrom ?? null,
        r.prompts && Object.keys(r.prompts).length ? JSON.stringify(r.prompts) : null,
        r.pipeline ? null : (r.project ?? null),
        r.pipeline ?? null,
        r.stepRun ?? null,
        r.stepRun ?? null,
        r.workId ?? null,
      );
    const id = Number(res.lastInsertRowid);
    if (r.request !== undefined || r.response !== undefined)
      this.db.prepare("INSERT INTO ai_logs (call_id, at, request, response) VALUES (?, ?, ?, ?)").run(id, this.now(), j(scrub(r.request)), j(scrub(r.response)));
    return id;
  }

  /** Secret values to keep out of logs (set by the app as secrets are read). */
  static secretValues = new Set<string>();

  /** The provider that last ran a session, and the one it stood in for if it was a failover. */
  sessionOwner(sessionId: string): { provider: string; failoverFrom: string | null } | null {
    const r = this.db.prepare("SELECT provider, failover_from FROM ai_calls WHERE session_id = ? ORDER BY id DESC LIMIT 1").get(sessionId) as { provider: string; failover_from: string | null } | undefined;
    return r ? { provider: r.provider, failoverFrom: r.failover_from } : null;
  }
  /**
   * Billed spend since `from`: vendor-reported or priced cost, plus API-equivalent cost when asked.
   * `unknown` counts calls whose cost isn't known.
   */
  spend(f: { from: number; pipeline?: string; project?: string; provider?: string; workId?: number; includeEquivalent?: boolean; failoverFrom?: string }): { usd: number; unknown: number } {
    const where = ["at >= ?"];
    const args: (string | number)[] = [f.from];
    if (f.pipeline) (where.push("pipeline = ?"), args.push(f.pipeline));
    // The project it was in at the time: a pipeline that moves leaves its past spend behind.
    if (f.project) (where.push("project = ?"), args.push(f.project));
    if (f.provider) (where.push("provider = ?"), args.push(f.provider));
    if (f.workId !== undefined) (where.push("work_id = ?"), args.push(f.workId));
    if (f.failoverFrom) (where.push("failover_from = ?"), args.push(f.failoverFrom));
    const counted = f.includeEquivalent ? "('vendor','price','api-equivalent')" : "('vendor','price')";
    const r = this.db
      .prepare(`SELECT COALESCE(SUM(CASE WHEN cost_source IN ${counted} THEN cost_usd END), 0) AS usd, SUM(CASE WHEN cost_source = 'unknown' AND ok = 1 THEN 1 ELSE 0 END) AS unknown FROM ai_calls WHERE ${where.join(" AND ")}`)
      .get(...args) as { usd: number; unknown: number | null };
    return { usd: r.usd ?? 0, unknown: r.unknown ?? 0 };
  }

  aiCalls(workId: number) {
    return this.db.prepare("SELECT * FROM ai_calls WHERE work_id = ? ORDER BY id").all(workId);
  }

  // ── what may run on this PC ──
  /** The programs connections may start (see program-trust.ts). */
  get programs() {
    return (this.programTrust ??= new ProgramTrust(this.db, () => this.now()));
  }
  private programTrust?: ProgramTrust;

  // ── module trust ──
  trusted(name: string, hash: string) {
    return !!this.db.prepare("SELECT 1 FROM module_trust WHERE name = ? AND hash = ?").get(name, hash);
  }
  trust(name: string, hash: string) {
    this.db.prepare("INSERT OR IGNORE INTO module_trust (name, hash, approved_at) VALUES (?, ?, ?)").run(name, hash, this.now());
  }
  /** Ends every approval of a module, whatever its contents were. */
  untrust(name: string) {
    this.db.prepare("DELETE FROM module_trust WHERE name = ?").run(name);
  }
}
