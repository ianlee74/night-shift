import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { outageOf } from "./step-errors.js";

/**
 * What Night Shift itself wrote on sources that judge who wrote what (the trust gate), and for which
 * item. With a sign-in that is the owner's own, a label or an issue of Night Shift's looks just like
 * the owner's, so this record is all that tells them apart. That's why it is written before the call
 * is made, keeps calls whose answer was lost, and is never cleared with the logs.
 */

export interface OwnWrite {
  at: number;
  workId: number | null;
  trust: "trusted" | "labelled" | "approved" | "untrusted" | null;
  approvedAt: number | null;
}

type Mark = { kind: "label" | "text" | "comment"; ref: string; label?: string; title?: string };

/** One spelling for an issue's ref: "Owner/Repo#12" and its web address are the same; "#12" stays short. */
export function refKey(ref: unknown): string {
  const s = String(ref ?? "").trim().toLowerCase();
  const m = /([\w.-]+\/[\w.-]+)(?:#|\/(?:issues|pull)\/)(\d+)(?:\D.*)?$/.exec(s);
  if (m) return `${m[1]}#${m[2]}`;
  const n = /^[\w.-]*#?(\d+)$/.exec(s);
  return n ? `#${n[1]}` : s;
}
const titleKey = (t: unknown) => createHash("sha256").update(String(t ?? "").trim().toLowerCase()).digest("hex").slice(0, 32);
const labelKey = (l: unknown) => String(l).trim().toLowerCase();
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : []);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** What a write tool leaves behind that the trust gate may ask about later. */
function marksOfCall(tool: string, input: unknown): Mark[] {
  const a = isObj(input) ? input : {};
  const made = (x: Record<string, unknown>, more: unknown = []): Mark[] => {
    const title = titleKey(x.title);
    return [{ kind: "text", ref: "", title }, ...[...strings(more), ...strings(x.labels)].map((l) => ({ kind: "label" as const, ref: "", title, label: labelKey(l) }))];
  };
  switch (tool) {
    case "add_labels":
      return strings(a.labels).map((l) => ({ kind: "label", ref: refKey(a.ref), label: labelKey(l) }));
    case "create_issue":
    case "create_pr":
      return made(a);
    case "create_issues":
      return (Array.isArray(a.issues) ? a.issues.filter(isObj) : []).flatMap((x) => made(x, a.labels));
    case "update_issue":
      return a.title !== undefined || a.body !== undefined ? [{ kind: "text", ref: refKey(a.ref) }] : [];
    case "comment":
    case "reply":
      return [{ kind: "comment", ref: refKey(a.ref) }];
    default:
      return [];
  }
}

export class OwnWrites {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number,
  ) {}

  /** Notes a write that is about to be made. Call what it returns with how it ended. */
  begin(c: { connector: string; tool: string; input: unknown; workId?: number | null }, at = this.now()): (r: { result?: unknown; error?: unknown }) => void {
    const marks = marksOfCall(c.tool, c.input);
    if (!marks.length) return () => {};
    const add = this.db.prepare("INSERT INTO own_writes (at, connector, kind, ref, label, title, work_id, trust) VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT trust FROM work WHERE id = ?))");
    const rows = marks.map((m) => ({ ...m, id: Number(add.run(at, c.connector, m.kind, m.ref, m.label ?? null, m.title ?? null, c.workId ?? null, c.workId ?? null).lastInsertRowid) }));
    return ({ result, error }) => {
      if (error !== undefined) {
        // Only a plain refusal says nothing was written. Making several things may have made some of them.
        if (!c.tool.startsWith("create_") && refused(error)) for (const r of rows) this.db.prepare("DELETE FROM own_writes WHERE id = ?").run(r.id);
        return;
      }
      const res = isObj(result) ? result : {};
      // A pull request that was there already isn't one we wrote.
      if (res.existing === true && c.tool === "create_pr") for (const r of rows) this.db.prepare("DELETE FROM own_writes WHERE id = ?").run(r.id);
      const refs = new Map((Array.isArray(res.issues) ? res.issues.filter(isObj) : [res]).map((x) => [titleKey(x.title), x.ref]));
      const comment = Number(res.id ?? /#comment-(\d+)$/.exec(String(res.ref ?? ""))?.[1]) || null;
      for (const r of rows) {
        const ref = r.title ? (refs.get(r.title) ?? (refs.size === 1 ? res.ref : undefined)) : res.ref;
        this.db.prepare("UPDATE own_writes SET done = 1, ref = ?, comment = ? WHERE id = ?").run(ref === undefined ? r.ref : refKey(ref), r.kind === "comment" ? comment : null, r.id);
      }
    };
  }

  /** Our writes of a label on this issue, oldest first. `title` finds the ones on an issue whose making got no answer. */
  labels(ref: string, label: string, title?: string): OwnWrite[] {
    return this.find("kind = 'label' AND label IN (?, '*')", [labelKey(label)], ref, title);
  }

  /** Our writes of this issue's own text: making it, or changing its title or body. */
  texts(ref: string, title?: string): OwnWrite[] {
    return this.find("kind = 'text'", [], ref, title);
  }

  /** Our writes of one comment, or, when `sure` is false, the ones on its issue whose number we never learned. */
  comments(ref: string, id: number, sure = true): OwnWrite[] {
    return sure ? this.find("kind = 'comment' AND comment = ?", [id], ref) : this.find("kind = 'comment' AND comment IS NULL", [], ref);
  }

  private find(where: string, args: (string | number)[], ref: string, title?: string): OwnWrite[] {
    const key = refKey(ref);
    // A call that got no answer may have named the issue only by its number: that counts for any repo.
    const short = `#${key.split("#").at(-1)}`;
    return this.db
      .prepare(
        `SELECT o.at AS at, o.work_id AS workId, COALESCE(w.trust, o.trust) AS trust, w.approved_at AS approvedAt FROM own_writes o LEFT JOIN work w ON w.id = o.work_id
         WHERE ${where.replace(/\b(kind|label|comment)\b(?= )/g, "o.$1")} AND (o.ref IN (?, ?) OR (o.ref = '' AND o.title = ?)) ORDER BY o.at, o.id`,
      )
      .all(...args, key, short, title === undefined ? "" : titleKey(title)) as unknown as OwnWrite[];
  }
}

/** The service answered, and its answer was no. */
function refused(e: unknown): boolean {
  if (outageOf(e) === "not-sent") return true;
  if (outageOf(e)) return false;
  for (let x = e as { status?: unknown; cause?: unknown } | undefined, n = 0; x && typeof x === "object" && n < 5; x = x.cause as typeof x, n++) if (typeof x.status === "number") return x.status >= 400 && x.status < 500 && x.status !== 408;
  return false;
}

/**
 * Makes the table from what the logs still hold. Where they were cleared, the time and the item are
 * still there, so a write for an item nobody had OK'd counts as any label or comment on its source.
 */
export function createOwnWrites(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE own_writes (
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, connector TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL,
      label TEXT, title TEXT, comment INTEGER, work_id INTEGER, trust TEXT, done INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX own_writes_ref ON own_writes (ref, kind);
    CREATE INDEX own_writes_title ON own_writes (title) WHERE ref = '';
  `);
  const w = new OwnWrites(db, () => Date.now());
  const parse = (s: string | null) => {
    try {
      return s ? (JSON.parse(s) as unknown) : undefined;
    } catch {
      return undefined;
    }
  };
  const rows = db
    .prepare(
      `SELECT t.at AS at, t.connector AS connector, t.tool AS tool, t.input AS input, t.result AS result, t.ok AS ok, t.work_id AS workId, w.origin_ref AS origin, w.trust AS trust
       FROM tool_calls t LEFT JOIN work w ON w.id = t.work_id
       WHERE t.tool IN ('add_labels', 'create_issue', 'create_issues', 'create_pr', 'update_issue', 'comment', 'reply') ORDER BY t.id`,
    )
    .all() as { at: number; connector: string; tool: string; input: string | null; result: string | null; ok: number; workId: number | null; origin: string | null; trust: string | null }[];
  const gap = db.prepare("INSERT INTO own_writes (at, connector, kind, ref, label, work_id, trust, done) VALUES (?, ?, ?, ?, ?, ?, ?, 1)");
  const made = db.prepare("SELECT DISTINCT ref FROM created_refs WHERE work_id = ? AND ref NOT LIKE '%#comment-%'");
  for (const r of rows) {
    const input = parse(r.input);
    if (input !== undefined) {
      const end = w.begin({ connector: r.connector, tool: r.tool, input, workId: r.workId }, r.at);
      if (r.ok) end({ result: parse(r.result) });
      continue;
    }
    if (r.workId === null || (r.trust !== "untrusted" && r.trust !== "approved")) continue;
    const kind = r.tool === "add_labels" ? "label" : r.tool === "comment" || r.tool === "reply" ? "comment" : "text";
    const refs = kind === "text" && r.tool !== "update_issue" ? (made.all(r.workId) as { ref: string }[]).map((x) => x.ref) : r.origin ? [r.origin] : [];
    for (const ref of refs) {
      gap.run(r.at, r.connector, kind, refKey(ref), kind === "label" ? "*" : null, r.workId, r.trust);
      if (kind === "text" && r.tool !== "update_issue") gap.run(r.at, r.connector, "label", refKey(ref), "*", r.workId, r.trust);
    }
  }
}
