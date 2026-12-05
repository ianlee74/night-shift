import fs from "node:fs";
import path from "node:path";
import type { Store } from "./store.js";

/**
 * Data retention: transcripts of finished work are removed after a number of days. Usage, cost,
 * timing and timeline rows are kept forever; only files under `<home>/transcripts/<work id>` go.
 */

export const RETENTION_KEY = "retention.transcriptDays";
export const RETENTION_DEFAULT_DAYS = 90;
const DAY = 86_400_000;
/** Stages that end work. A failed item retried after its transcript went starts a fresh session. */
const FINISHED = new Set(["done", "cancelled", "failed"]);

export const retentionDays = (s: Store): number => s.setting<number>(RETENTION_KEY, RETENTION_DEFAULT_DAYS);

function dirSize(dir: string): number {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    try {
      n += e.isDirectory() ? dirSize(p) : fs.statSync(p).size;
    } catch {}
  }
  return n;
}

/** Bytes and work items the transcripts folder holds. */
export function transcriptDisk(home: string): { bytes: number; items: number } {
  const root = path.join(home, "transcripts");
  if (!fs.existsSync(root)) return { bytes: 0, items: 0 };
  let bytes = 0;
  let items = 0;
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    items++;
    try {
      bytes += dirSize(path.join(root, e.name));
    } catch {}
  }
  return { bytes, items };
}

/**
 * Removes the transcripts of work that finished (done, cancelled or failed) more than `days` ago. 0 keeps
 * them forever. `busy` lists work ids with a step running, which are always skipped.
 */
export function pruneTranscripts(s: Store, home: string, now: number, days: number, busy: (id: number) => boolean = () => false): { removed: number; bytes: number } {
  const out = { removed: 0, bytes: 0 };
  if (!(days > 0)) return out;
  const root = path.resolve(home, "transcripts");
  if (!fs.existsSync(root)) return out;
  const cutoff = now - days * DAY;
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory() || !/^\d+$/.test(e.name)) continue;
    const id = Number(e.name);
    const w = s.work(id);
    if (!w || !FINISHED.has(w.stage) || w.stage_since > cutoff || busy(id)) continue;
    const dir = path.resolve(root, e.name);
    if (path.dirname(dir) !== root) continue; // never outside <home>/transcripts
    try {
      const size = dirSize(dir);
      fs.rmSync(dir, { recursive: true, force: true });
      out.removed++;
      out.bytes += size;
    } catch {}
  }
  return out;
}
