import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

/** Local run store: a cache plus history (SPEC §7). Records are never deleted. */

export type RunStatus =
  | "queued"
  | "running"
  | "waiting"
  | "finished"
  | "failed"
  | "stopped"
  | "interrupted";

export type JobName = "triage" | "implement" | "resolve" | "merge" | "release-note";

export interface RunRow {
  id: string;
  project: string;
  job: JobName;
  ticket: string | null;
  pr: string | null;
  instance: string;
  provider_session_id: string | null;
  worktree: string | null;
  branch: string | null;
  status: RunStatus;
  outcome: string | null;
  report_json: string | null;
  started_at: string;
  ended_at: string | null;
  turns: number;
  transcript_path: string | null;
  parent_run_id: string | null;
}

export interface EventRow {
  id: number;
  run_id: string | null;
  project: string | null;
  at: string;
  kind: string;
  message: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  job TEXT NOT NULL,
  ticket TEXT,
  pr TEXT,
  instance TEXT NOT NULL,
  provider_session_id TEXT,
  worktree TEXT,
  branch TEXT,
  status TEXT NOT NULL,
  outcome TEXT,
  report_json TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  turns INTEGER NOT NULL DEFAULT 0,
  transcript_path TEXT,
  parent_run_id TEXT REFERENCES runs(id)
);
CREATE INDEX IF NOT EXISTS runs_project_started ON runs(project, started_at DESC);
CREATE INDEX IF NOT EXISTS runs_ticket ON runs(ticket);
CREATE INDEX IF NOT EXISTS runs_pr ON runs(pr);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT REFERENCES runs(id),
  project TEXT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  message TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_at ON events(at DESC);

CREATE TABLE IF NOT EXISTS tickets (
  ref TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  title TEXT,
  state TEXT,
  labels_json TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS prs (
  ref TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  title TEXT,
  head_sha TEXT,
  state TEXT,
  ours INTEGER NOT NULL DEFAULT 0,
  creator_instance TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS instances (
  name TEXT PRIMARY KEY,
  login TEXT,
  last_seen TEXT
);

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS needs_you (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  run_id TEXT REFERENCES runs(id),
  message TEXT NOT NULL,
  url TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS needs_you_open ON needs_you(resolved_at);

-- The owner's priority order for a job's queue on this machine; tickets not listed follow, oldest first.
CREATE TABLE IF NOT EXISTS queue_order (
  project TEXT NOT NULL,
  job TEXT NOT NULL,
  ref TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (project, job, ref)
);
`;

export type NeedsYouKind =
  | "question"
  | "approval"
  | "blocked"
  | "conflict"
  | "retries"
  | "signin"
  | "usage"
  | "review"
  | "cleanup"
  | "release"
  | "manual-review"
  | "checkout";

export interface NeedsYouRow {
  id: number;
  project: string;
  kind: NeedsYouKind;
  ref: string;
  run_id: string | null;
  message: string;
  url: string | null;
  created_at: string;
  resolved_at: string | null;
}

export class Store {
  readonly db: Database.Database;

  constructor(file: string) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.exec(SCHEMA);
    this.db.prepare("INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', '1')").run();
  }

  close() {
    this.db.close();
  }

  insertRun(r: Omit<RunRow, "turns"> & { turns?: number }) {
    this.db
      .prepare(
        `INSERT INTO runs (id, project, job, ticket, pr, instance, provider_session_id, worktree, branch,
           status, outcome, report_json, started_at, ended_at, turns, transcript_path, parent_run_id)
         VALUES (@id, @project, @job, @ticket, @pr, @instance, @provider_session_id, @worktree, @branch,
           @status, @outcome, @report_json, @started_at, @ended_at, @turns, @transcript_path, @parent_run_id)`,
      )
      .run({ ...r, turns: r.turns ?? 0 });
  }

  getRun(id: string): RunRow | undefined {
    return this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as RunRow | undefined;
  }

  listRuns(q: {
    project?: string;
    job?: string;
    status?: string;
    text?: string;
    limit?: number;
    offset?: number;
  }): { rows: RunRow[]; total: number } {
    const where: string[] = [];
    const args: Record<string, unknown> = {};
    if (q.project) (where.push("project = @project"), (args.project = q.project));
    if (q.job) (where.push("job = @job"), (args.job = q.job));
    if (q.status) (where.push("status = @status"), (args.status = q.status));
    if (q.text) {
      where.push(
        "(ticket LIKE @text ESCAPE '\\' OR pr LIKE @text ESCAPE '\\' OR outcome LIKE @text ESCAPE '\\' OR id LIKE @text ESCAPE '\\')",
      );
      args.text = `%${q.text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = (this.db.prepare(`SELECT COUNT(*) n FROM runs ${clause}`).get(args) as { n: number }).n;
    const rows = this.db
      .prepare(`SELECT * FROM runs ${clause} ORDER BY started_at DESC LIMIT @limit OFFSET @offset`)
      .all({ ...args, limit: Math.min(q.limit ?? 50, 500), offset: q.offset ?? 0 }) as RunRow[];
    return { rows, total };
  }

  activeRuns(): RunRow[] {
    return this.db
      .prepare("SELECT * FROM runs WHERE status IN ('queued','running','waiting') ORDER BY started_at")
      .all() as RunRow[];
  }

  addEvent(e: { run_id?: string | null; project?: string | null; kind: string; message: string; at?: string }) {
    this.db
      .prepare("INSERT INTO events (run_id, project, at, kind, message) VALUES (?, ?, ?, ?, ?)")
      .run(e.run_id ?? null, e.project ?? null, e.at ?? new Date().toISOString(), e.kind, e.message);
  }

  recentEvents(limit = 20, project?: string): EventRow[] {
    if (project) {
      return this.db
        .prepare("SELECT * FROM events WHERE project = ? ORDER BY at DESC, id DESC LIMIT ?")
        .all(project, limit) as EventRow[];
    }
    return this.db.prepare("SELECT * FROM events ORDER BY at DESC, id DESC LIMIT ?").all(limit) as EventRow[];
  }

  runEvents(runId: string): EventRow[] {
    return this.db.prepare("SELECT * FROM events WHERE run_id = ? ORDER BY at, id").all(runId) as EventRow[];
  }

  updateRun(id: string, patch: Partial<Omit<RunRow, "id">>) {
    const keys = Object.keys(patch).filter((k) => /^[a-z_]+$/.test(k));
    if (!keys.length) return;
    this.db
      .prepare(`UPDATE runs SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`)
      .run({ ...patch, id });
  }

  runsFor(ref: { ticket?: string; pr?: string }): RunRow[] {
    if (ref.ticket) {
      return this.db.prepare("SELECT * FROM runs WHERE ticket = ? ORDER BY started_at").all(ref.ticket) as RunRow[];
    }
    return this.db.prepare("SELECT * FROM runs WHERE pr = ? ORDER BY started_at").all(ref.pr ?? "") as RunRow[];
  }

  /** Refs in the owner's order for one job's queue, first to last. */
  queueOrder(project: string, job: string): string[] {
    return (
      this.db.prepare("SELECT ref FROM queue_order WHERE project = ? AND job = ? ORDER BY position").all(project, job) as { ref: string }[]
    ).map((r) => r.ref);
  }

  setQueueOrder(project: string, job: string, refs: string[]) {
    const tx = this.db.transaction(() => {
      this.db.prepare("DELETE FROM queue_order WHERE project = ? AND job = ?").run(project, job);
      const ins = this.db.prepare("INSERT OR IGNORE INTO queue_order (project, job, ref, position) VALUES (?, ?, ?, ?)");
      refs.forEach((ref, i) => ins.run(project, job, ref, i));
    });
    tx();
  }

  getMeta(key: string): string | undefined {
    return (this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }

  setMeta(key: string, value: string | null) {
    if (value === null) this.db.prepare("DELETE FROM meta WHERE key = ?").run(key);
    else this.db.prepare("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  /** Adds an open Needs-you item unless one of the same kind is already open for the ref. */
  addNeedsYou(n: { project: string; kind: NeedsYouKind; ref: string; run_id?: string | null; message: string; url?: string | null }): number {
    const open = this.db
      .prepare("SELECT id FROM needs_you WHERE project = ? AND kind = ? AND ref = ? AND resolved_at IS NULL")
      .get(n.project, n.kind, n.ref) as { id: number } | undefined;
    if (open) {
      this.db.prepare("UPDATE needs_you SET message = ?, run_id = COALESCE(?, run_id), url = COALESCE(?, url) WHERE id = ?").run(n.message, n.run_id ?? null, n.url ?? null, open.id);
      return open.id;
    }
    return Number(
      this.db
        .prepare("INSERT INTO needs_you (project, kind, ref, run_id, message, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(n.project, n.kind, n.ref, n.run_id ?? null, n.message, n.url ?? null, new Date().toISOString()).lastInsertRowid,
    );
  }

  openNeedsYou(project?: string): NeedsYouRow[] {
    if (project) {
      return this.db.prepare("SELECT * FROM needs_you WHERE resolved_at IS NULL AND project = ? ORDER BY created_at").all(project) as NeedsYouRow[];
    }
    return this.db.prepare("SELECT * FROM needs_you WHERE resolved_at IS NULL ORDER BY created_at").all() as NeedsYouRow[];
  }

  getNeedsYou(id: number): NeedsYouRow | undefined {
    return this.db.prepare("SELECT * FROM needs_you WHERE id = ?").get(id) as NeedsYouRow | undefined;
  }

  resolveNeedsYou(where: { id?: number; project?: string; kind?: NeedsYouKind; ref?: string }) {
    const now = new Date().toISOString();
    if (where.id !== undefined) {
      this.db.prepare("UPDATE needs_you SET resolved_at = ? WHERE id = ? AND resolved_at IS NULL").run(now, where.id);
      return;
    }
    this.db
      .prepare("UPDATE needs_you SET resolved_at = ? WHERE resolved_at IS NULL AND project = ? AND ref = ? AND (? IS NULL OR kind = ?)")
      .run(now, where.project ?? "", where.ref ?? "", where.kind ?? null, where.kind ?? null);
  }

  /** SPEC §7.4: runs left `running` by a process that is gone become `interrupted`. */
  markInterrupted(): number {
    return this.db
      .prepare("UPDATE runs SET status = 'interrupted', ended_at = ? WHERE status = 'running'")
      .run(new Date().toISOString()).changes;
  }
}
