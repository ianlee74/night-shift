import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { DatabaseSync } from "node:sqlite";
import { maskOf, type Mask } from "../shared/mask.js";
import type { Secrets } from "./gateway.js";
import { tx, type Store } from "./store.js";

/**
 * Hides saved secrets in what was logged before Night Shift hid them itself (up to 2.2.19). Runs once
 * after an update, in the background: the logs in the database, then the transcripts and host logs.
 * It can find only secrets that are still saved. What new versions log is masked as it's written.
 */

/** The setting that says it's done. */
export const OLD_LOGS_KEY = "logs.oldMasked";

/** The columns `scrub` covers when they're written; nothing here is read back as a value to use. `json`: parsed first. */
const COLUMNS: { table: string; key: string; json?: string[]; text?: string[] }[] = [
  { table: "timeline", key: "id", text: ["text"], json: ["data"] },
  { table: "ai_logs", key: "call_id", json: ["request", "response"] },
  { table: "ai_calls", key: "id", text: ["error"] },
  { table: "step_runs", key: "id", json: ["input", "result"], text: ["error"] },
  { table: "tool_calls", key: "id", json: ["input", "result"], text: ["error"] },
  { table: "branches", key: "id", text: ["reason"] },
  { table: "needs", key: "id", text: ["question"] },
  { table: "actions", key: "id", text: ["summary"] },
];
/** Characters of log looked through before the engine gets its turn. */
const SLICE = 2_000_000;

export interface OldLogs {
  rows: number;
  files: number;
  /** Files that couldn't be changed now. They're tried again at the next start. */
  left: number;
}

export async function maskOldLogs(o: { db: DatabaseSync; store: Store; secrets: Secrets; home: string; busy: (workId: number) => boolean; stopping: () => boolean; retryMs?: number }): Promise<OldLogs | null> {
  if (o.store.setting<boolean>(OLD_LOGS_KEY, false)) return null;
  const values: string[] = [];
  for (const n of await o.secrets.list()) {
    const v = await o.secrets.get(n);
    if (v && v.length >= 6) values.push(v);
  }
  const out: OldLogs = { rows: 0, files: 0, left: 0 };
  if (values.length) {
    const mask = maskOf(values);
    // What a changed row held is overwritten in the file too, not only let go of.
    o.db.exec("PRAGMA secure_delete = ON");
    for (const c of COLUMNS) {
      const n = await maskTable(o, c, mask);
      if (n === null) return null;
      out.rows += n;
    }
    o.db.exec("PRAGMA secure_delete = OFF");
    // The write-ahead log still has the old pages until it's emptied.
    if (out.rows) o.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    let files = await maskFiles(o, mask);
    // A step that is running writes its transcript, so that one waits until the step ends.
    while (files) {
      out.files += files.files;
      out.left = files.failed;
      if (!files.busy.length) break;
      for (const until = Date.now() + (o.retryMs ?? 60_000); Date.now() < until && !o.stopping(); ) await sleep(Math.min(500, o.retryMs ?? 500));
      const failed = files.failed;
      files = await maskFiles(o, mask, files.busy);
      if (files) files.failed += failed;
    }
    if (!files) return null;
  }
  if (!out.left) o.store.setSetting(OLD_LOGS_KEY, true);
  return out;
}

async function maskTable(o: { db: DatabaseSync; stopping: () => boolean }, c: (typeof COLUMNS)[number], mask: Mask): Promise<number | null> {
  const cols = [...(c.text ?? []), ...(c.json ?? [])];
  const read = o.db.prepare(`SELECT ${c.key} AS k, ${cols.join(", ")} FROM ${c.table} WHERE ${c.key} > ? ORDER BY ${c.key} LIMIT 1`);
  const write = o.db.prepare(`UPDATE ${c.table} SET ${cols.map((x) => `${x} = ?`).join(", ")} WHERE ${c.key} = ?`);
  let changed = 0;
  for (let at = -1, more = true; more; ) {
    if (o.stopping()) return null;
    tx(o.db, () => {
      for (let size = 0; size < SLICE; ) {
        const r = read.get(at) as ({ k: number } & Record<string, string | null>) | undefined;
        if (!r) return void (more = false);
        at = r.k;
        size += 200;
        const now = cols.map((x) => {
          const v = r[x];
          if (typeof v !== "string") return v ?? null;
          size += v.length;
          const text = mask.text(v);
          return text !== v && c.json?.includes(x) ? mask.line(v) : text;
        });
        if (cols.some((x, i) => now[i] !== (r[x] ?? null))) {
          write.run(...now, at);
          changed++;
        }
      }
    });
    await sleep(5);
  }
  return changed;
}

/** The files under the transcripts and logs folders, or only those given. Null when stopped on the way. */
async function maskFiles(o: { home: string; busy: (workId: number) => boolean; stopping: () => boolean }, mask: Mask, only?: string[]): Promise<{ files: number; failed: number; busy: string[] } | null> {
  const out = { files: 0, failed: 0, busy: [] as string[] };
  for (const n of only ?? [...namesIn(o.home, "transcripts"), ...namesIn(o.home, "logs")]) {
    if (o.stopping()) return null;
    const item = /^transcripts[\\/](\d+)[\\/]/.exec(n)?.[1];
    if (item && o.busy(Number(item))) out.busy.push(n);
    else
      try {
        if (maskFile(path.join(o.home, n), mask)) out.files++;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") out.failed++;
      }
    await sleep(1);
  }
  return out;
}

function namesIn(home: string, dir: string): string[] {
  try {
    return fs
      .readdirSync(path.join(home, dir), { recursive: true, encoding: "utf8" })
      .filter((n) => /\.(jsonl|log)(\.\d+)?$/i.test(n))
      .map((n) => path.join(dir, n));
  } catch {
    return [];
  }
}

/** Done in one go, so nothing this process adds to the file in the meantime can be lost. */
function maskFile(file: string, mask: Mask): boolean {
  const st = fs.lstatSync(file);
  if (!st.isFile()) return false;
  const old = fs.readFileSync(file, "utf8");
  // Most files hold none, and looking is much quicker than parsing each line.
  if (mask.text(old) === old) return false;
  const now = old
    .split("\n")
    .map((l) => mask.line(l))
    .join("\n");
  if (now === old) return false;
  const tmp = `${file}.masking`;
  try {
    fs.writeFileSync(tmp, now);
    fs.utimesSync(tmp, st.atime, st.mtime);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return true;
}
