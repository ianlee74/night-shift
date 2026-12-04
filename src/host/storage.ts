import type { AppStatus } from "../shared/protocol.js";

/**
 * Storage check for milestone 1: opens the database with Node's built-in `node:sqlite` (present in
 * Electron 45's Node 24 and in system Node 22.13+), so no native module has to match Electron's
 * ABI. The real store and its schema arrive in milestone 2.
 */

export type Db = import("node:sqlite").DatabaseSync;

export async function openStorage(file: string): Promise<{ db: Db | null; info: AppStatus["storage"] }> {
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(file);
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);");
    db.prepare("INSERT INTO meta (key, value) VALUES ('schema', '0') ON CONFLICT(key) DO NOTHING").run();
    const v = db.prepare("SELECT sqlite_version() AS v").get() as { v: string };
    return { db, info: { driver: "node:sqlite", sqlite: v.v } };
  } catch (e) {
    return { db: null, info: { driver: "none", error: (e as Error).message } };
  }
}
