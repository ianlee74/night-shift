import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { programLine, programOf, type Program } from "../shared/program.js";

/**
 * Which programs the owner has approved for which connection. A connection that starts a program can
 * come from a file someone else wrote, so the gateway starts it only once its exact command,
 * arguments, folder and environment settings are approved; changing any of them needs a new OK.
 */

/** What identifies a program: everything that decides what runs. */
export function programHash(p: Program): string {
  const sorted = (r: Record<string, string>) => Object.entries(r).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash("sha256")
    .update(JSON.stringify([p.command, p.args, p.cwd ?? "", sorted(p.env), sorted(p.secretEnv)]))
    .digest("hex");
}

export interface ProgramState {
  /** The command as one line, to show. */
  line: string;
  hash: string;
  approved: boolean;
}

export class ProgramTrust {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number,
  ) {}

  /** What a connection would start and whether that is approved; null when it starts nothing. */
  state(c: { id: string; type: string; config?: unknown }): ProgramState | null {
    const p = programOf(c.type, c.config);
    if (!p) return null;
    const hash = programHash(p);
    return { line: programLine(p), hash, approved: !!this.db.prepare("SELECT 1 FROM program_trust WHERE connector = ? AND hash = ?").get(c.id, hash) };
  }

  /** Approves what this connection starts now. Any earlier approval for it ends. */
  approve(c: { id: string; type: string; config?: unknown }) {
    const p = programOf(c.type, c.config);
    this.forget(c.id);
    if (p) this.db.prepare("INSERT INTO program_trust (connector, hash, approved_at) VALUES (?, ?, ?)").run(c.id, programHash(p), this.now());
  }

  /** A removed connection's approval goes with it, so another made with its id starts unapproved. */
  forget(id: string) {
    this.db.prepare("DELETE FROM program_trust WHERE connector = ?").run(id);
  }
}

/** Why a connection's program may not start, as told to the owner. */
export const notApproved = (name: string, line: string) => `"${name}" starts a program on this PC that you haven't approved: ${line}. Check it, then approve it in Settings → Connectors`;

/** Connections made before programs needed an OK were set up by the owner: they keep working. */
export function approveExisting(db: DatabaseSync) {
  db.exec("CREATE TABLE program_trust (connector TEXT NOT NULL, hash TEXT NOT NULL, approved_at INTEGER NOT NULL, PRIMARY KEY (connector, hash))");
  const t = new ProgramTrust(db, () => Date.now());
  for (const r of db.prepare("SELECT id, data FROM config WHERE kind = 'connector'").all() as { id: string; data: string }[]) {
    try {
      t.approve({ ...(JSON.parse(r.data) as { type: string }), id: r.id });
    } catch {
      /* a row that can't be read starts nothing */
    }
  }
}
