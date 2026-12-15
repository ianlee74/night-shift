import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backupFileName, parseBackupName, writeUpdateBackup } from "../src/main/update-backup.js";

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-upd-"));
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

const T = new Date(Date.UTC(2026, 11, 15, 23, 23, 43));
const dir = () => path.join(home, "update-backups");

function seedDb() {
  const db = new DatabaseSync(path.join(home, "night-shift.db"));
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("CREATE TABLE t (v TEXT)");
  db.exec("INSERT INTO t VALUES ('one')");
  return db;
}

describe("names", () => {
  it("builds the file name", () => {
    expect(backupFileName("2.0.10", T)).toBe("night-shift-v2.0.10-20261215-232343.db");
    expect(backupFileName("a/b c", T)).toBe("night-shift-va_b_c-20261215-232343.db");
  });
  it("parses names", () => {
    expect(parseBackupName("night-shift-v2.0.10-20261215-232343.db")).toEqual({ version: "2.0.10", stamp: "20261215-232343" });
    expect(parseBackupName("night-shift-v2.0.10-20261215-232343-2.db")).toEqual({ version: "2.0.10", stamp: "20261215-232343" });
    for (const n of ["notes.txt", "night-shift.db", "night-shift-v2.0.10.db"]) expect(parseBackupName(n)).toBeNull();
  });
});

describe("writeUpdateBackup", () => {
  it("copies the database, including rows held by a live WAL connection", () => {
    const db = seedDb();
    db.exec("INSERT INTO t VALUES ('two')");
    const p = writeUpdateBackup(home, "2.0.10", T);
    db.close();
    expect(path.basename(p)).toBe("night-shift-v2.0.10-20261215-232343.db");
    const b = new DatabaseSync(p);
    expect(b.prepare("SELECT v FROM t ORDER BY rowid").all().map(r => r.v)).toEqual(["one", "two"]);
    b.close();
    expect(fs.readdirSync(dir()).filter(n => n.endsWith(".tmp"))).toEqual([]);
  });

  it("gives backups in the same second distinct names", () => {
    seedDb().close();
    const a = writeUpdateBackup(home, "2.0.10", T);
    const b = writeUpdateBackup(home, "2.0.10", T);
    expect(path.basename(b)).toBe("night-shift-v2.0.10-20261215-232343-2.db");
    expect(a).not.toBe(b);
  });

  it("keeps the 10 newest and leaves other files alone", () => {
    seedDb().close();
    fs.mkdirSync(dir());
    for (let i = 1; i <= 12; i++) fs.writeFileSync(path.join(dir(), backupFileName("1.0.0", new Date(Date.UTC(2026, 0, i)))), "x");
    fs.writeFileSync(path.join(dir(), "readme.txt"), "keep");
    fs.writeFileSync(path.join(dir(), "night-shift-v1.0.0-20260101-000000.db.tmp"), "junk");
    const p = writeUpdateBackup(home, "2.0.10", T);
    const left = fs.readdirSync(dir()).sort();
    expect(left).toContain("readme.txt");
    expect(left.filter(n => parseBackupName(n))).toHaveLength(10);
    expect(left).toContain(path.basename(p));
    expect(left).not.toContain(backupFileName("1.0.0", new Date(Date.UTC(2026, 0, 1))));
    expect(left).not.toContain(backupFileName("1.0.0", new Date(Date.UTC(2026, 0, 3))));
    expect(left).toContain(backupFileName("1.0.0", new Date(Date.UTC(2026, 0, 4))));
    expect(left.some(n => n.endsWith(".tmp"))).toBe(false);
  });

  it("throws without a database and doesn't prune", () => {
    fs.mkdirSync(dir());
    for (let i = 1; i <= 11; i++) fs.writeFileSync(path.join(dir(), backupFileName("1.0.0", new Date(Date.UTC(2026, 0, i)))), "x");
    expect(() => writeUpdateBackup(home, "2.0.10", T)).toThrow();
    expect(fs.readdirSync(dir())).toHaveLength(11);
  });
});
