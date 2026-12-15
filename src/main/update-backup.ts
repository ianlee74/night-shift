import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { files } from "../shared/home.js";

/** How many update backups are kept. */
export const UPDATE_BACKUPS_KEPT = 10;

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** `night-shift-v<version>-<YYYYMMDD>-<HHMMSS>.db`, in UTC. */
export function backupFileName(version: string, now: Date): string {
  const v = version.replace(/[^0-9A-Za-z.+-]/g, "_");
  const d = `${pad(now.getUTCFullYear(), 4)}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`;
  const t = `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  return `night-shift-v${v}-${d}-${t}.db`;
}

const NAME = /^night-shift-v(.+)-(\d{8}-\d{6})(?:-(\d+))?\.db$/;

export function parseBackupName(name: string): { version: string; stamp: string } | null {
  const m = NAME.exec(name);
  return m ? { version: m[1]!, stamp: m[2]! } : null;
}

/** Deletes all but the `keep` newest backups (by the name's stamp) and leftover .tmp files. Returns the deleted names. */
export function pruneUpdateBackups(dir: string, keep = UPDATE_BACKUPS_KEPT): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const deleted: string[] = [];
  const rm = (n: string) => {
    try {
      fs.rmSync(path.join(dir, n), { force: true });
      deleted.push(n);
    } catch {
      // keep going
    }
  };
  for (const n of names) if (/^night-shift-v.*\.db\.tmp$/.test(n)) rm(n);
  const backups = names
    .map(n => {
      const m = NAME.exec(n);
      return m ? { n, stamp: m[2]!, seq: m[3] ? Number(m[3]) : 1 } : null;
    })
    .filter((x): x is { n: string; stamp: string; seq: number } => x !== null)
    .sort((a, b) => (a.stamp !== b.stamp ? (a.stamp < b.stamp ? 1 : -1) : a.seq !== b.seq ? b.seq - a.seq : a.n < b.n ? 1 : -1));
  for (const b of backups.slice(keep)) rm(b.n);
  return deleted;
}

/** Copies the database to `<home>/update-backups/`, then prunes. Throws on failure. Returns the new file's path. */
export function writeUpdateBackup(home: string, version: string, now = new Date()): string {
  const src = files.database(home);
  if (!fs.existsSync(src)) throw new Error("night-shift.db doesn't exist");
  const dir = files.updateBackups(home);
  fs.mkdirSync(dir, { recursive: true });
  const base = backupFileName(version, now);
  let name = base;
  for (let i = 2; fs.existsSync(path.join(dir, name)); i++) name = base.replace(/\.db$/, `-${i}.db`);
  const final = path.join(dir, name);
  const tmp = final + ".tmp";
  fs.rmSync(tmp, { force: true });
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(src);
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    db.close();
    db = null;
    fs.renameSync(tmp, final);
  } catch (e) {
    try {
      db?.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  pruneUpdateBackups(dir);
  return final;
}
