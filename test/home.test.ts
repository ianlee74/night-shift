import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { moveHome, type MoveOps } from "../src/main/home-move.js";
import { defaultHome, legacyHome, resolveHome } from "../src/shared/home.js";

let base: string;
let savedEnv: string | undefined;

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "ns-home-"));
  savedEnv = process.env.NIGHT_SHIFT_HOME;
  delete process.env.NIGHT_SHIFT_HOME;
});
afterEach(() => {
  if (savedEnv === undefined) delete process.env.NIGHT_SHIFT_HOME;
  else process.env.NIGHT_SHIFT_HOME = savedEnv;
  fs.rmSync(base, { recursive: true, force: true });
});

const w = (...p: string[]) => path.join(base, ...p);
function put(file: string, text = "x"): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
function ns2(dir: string): void {
  put(path.join(dir, "night-shift.db"), "db");
  put(path.join(dir, "install-token"), "tok");
  put(path.join(dir, "secrets.json"), "{}");
  put(path.join(dir, "workspaces", "1", "a", "file"), "hello");
}
function ns1(dir: string): void {
  put(path.join(dir, "nightshift.db"), "old-db");
  put(path.join(dir, "daemon.json"), "{}");
}
const real: MoveOps = {
  rename: (a, b) => fs.renameSync(a, b),
  link: (t, at) => fs.symlinkSync(t, at, process.platform === "win32" ? "junction" : "dir"),
};
const ebusy = (): never => {
  throw Object.assign(new Error("busy"), { code: "EBUSY" });
};

describe("names", () => {
  it("drops the -2", () => {
    expect(path.basename(defaultHome(false, base))).toBe("night-shift");
    expect(path.basename(defaultHome(true, base))).toBe("night-shift-dev");
    expect(path.basename(legacyHome(false, base))).toBe("night-shift-2");
    expect(path.basename(legacyHome(true, base))).toBe("night-shift-2-dev");
  });
});

describe("resolveHome", () => {
  it("uses NIGHT_SHIFT_HOME first", () => {
    process.env.NIGHT_SHIFT_HOME = w("elsewhere");
    expect(resolveHome(false, base)).toBe(w("elsewhere"));
  });
  it("uses a real legacy dir, the new name for a link or nothing", () => {
    expect(resolveHome(false, base)).toBe(w("night-shift"));
    fs.mkdirSync(w("night-shift-2"));
    expect(resolveHome(false, base)).toBe(w("night-shift-2"));
    fs.rmdirSync(w("night-shift-2"));
    fs.mkdirSync(w("night-shift"));
    fs.symlinkSync(w("night-shift"), w("night-shift-2"), process.platform === "win32" ? "junction" : "dir");
    expect(resolveHome(false, base)).toBe(w("night-shift"));
  });
  it("stays on night-shift-2 while night-shift is a Night Shift 1 folder", () => {
    ns1(w("night-shift"));
    expect(resolveHome(false, base)).toBe(w("night-shift-2"));
  });
});

describe("moveHome", () => {
  it("creates only night-shift on a fresh base", () => {
    const r = moveHome(false, base);
    expect(r).toMatchObject({ home: w("night-shift"), moved: false, warnings: [] });
    expect(fs.readdirSync(base)).toEqual(["night-shift"]);
  });

  it("moves a legacy home and leaves a link", () => {
    ns2(w("night-shift-2"));
    const r = moveHome(false, base);
    expect(r).toMatchObject({ home: w("night-shift"), moved: true, warnings: [] });
    expect(fs.readFileSync(w("night-shift", "workspaces", "1", "a", "file"), "utf8")).toBe("hello");
    expect(fs.readFileSync(w("night-shift", "install-token"), "utf8")).toBe("tok");
    expect(fs.lstatSync(w("night-shift-2")).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(w("night-shift-2"))).toBe(fs.realpathSync(w("night-shift")));
    expect(fs.readFileSync(w("night-shift-2", "workspaces", "1", "a", "file"), "utf8")).toBe("hello");
  });

  it("is a no-op the second time", () => {
    ns2(w("night-shift-2"));
    moveHome(false, base);
    expect(moveHome(false, base)).toMatchObject({ home: w("night-shift"), moved: false, warnings: [] });
  });

  it("sets a Night Shift 1 folder aside, then moves", () => {
    ns1(w("night-shift"));
    ns2(w("night-shift-2"));
    const r = moveHome(false, base);
    expect(r).toMatchObject({ home: w("night-shift"), moved: true, parked: w("night-shift-1") });
    expect(fs.readFileSync(w("night-shift-1", "nightshift.db"), "utf8")).toBe("old-db");
    expect(fs.existsSync(w("night-shift", "night-shift.db"))).toBe(true);
  });

  it("picks the next free park name", () => {
    fs.mkdirSync(w("night-shift-1"));
    ns1(w("night-shift"));
    ns2(w("night-shift-2"));
    expect(moveHome(false, base).parked).toBe(w("night-shift-1-2"));
  });

  it("does the same for dev and leaves the installed names alone", () => {
    ns1(w("night-shift-dev"));
    ns2(w("night-shift-2-dev"));
    ns2(w("night-shift-2"));
    const r = moveHome(true, base);
    expect(r).toMatchObject({ home: w("night-shift-dev"), moved: true, parked: w("night-shift-1-dev") });
    expect(fs.lstatSync(w("night-shift-2")).isDirectory()).toBe(true);
    expect(fs.lstatSync(w("night-shift-2")).isSymbolicLink()).toBe(false);
    expect(fs.existsSync(w("night-shift"))).toBe(false);
  });

  it("never merges two Night Shift homes", () => {
    ns2(w("night-shift-2"));
    ns2(w("night-shift"));
    const r = moveHome(false, base);
    expect(r.home).toBe(w("night-shift-2"));
    expect(r.moved).toBe(false);
    expect(r.warnings).toHaveLength(1);
    expect(fs.lstatSync(w("night-shift-2")).isSymbolicLink()).toBe(false);
  });

  it("replaces an empty night-shift, but not one with other content", () => {
    ns2(w("night-shift-2"));
    fs.mkdirSync(w("night-shift"));
    expect(moveHome(false, base)).toMatchObject({ home: w("night-shift"), moved: true });

    fs.rmSync(w("night-shift-2"), { recursive: true, force: true });
    fs.rmSync(w("night-shift"), { recursive: true, force: true });
    ns2(w("night-shift-2"));
    put(w("night-shift", "unknown.txt"));
    const r = moveHome(false, base);
    expect(r.home).toBe(w("night-shift-2"));
    expect(r.warnings).toHaveLength(1);
    expect(fs.existsSync(w("night-shift", "unknown.txt"))).toBe(true);
    expect(fs.existsSync(w("night-shift-2", "night-shift.db"))).toBe(true);
  });

  it("keeps using the old home when the rename fails, and moves next time", () => {
    ns2(w("night-shift-2"));
    const r = moveHome(false, base, { ...real, rename: ebusy });
    expect(r.home).toBe(w("night-shift-2"));
    expect(r.moved).toBe(false);
    expect(r.warnings.join()).toContain("EBUSY");
    expect(fs.existsSync(w("night-shift-2", "night-shift.db"))).toBe(true);
    expect(fs.readFileSync(w("night-shift-2", "logs", "home-move.log"), "utf8")).toContain("EBUSY");
    expect(moveHome(false, base)).toMatchObject({ home: w("night-shift"), moved: true });
  });

  it("reports a failed link but still moved", () => {
    ns2(w("night-shift-2"));
    const r = moveHome(false, base, {
      ...real,
      link: () => {
        throw new Error("no link");
      },
    });
    expect(r).toMatchObject({ home: w("night-shift"), moved: true });
    expect(r.warnings.join()).toContain("link");
  });

  it("stays on night-shift-2 when the Night Shift 1 folder can't be set aside", () => {
    ns1(w("night-shift"));
    const r = moveHome(false, base, { ...real, rename: ebusy });
    expect(r.home).toBe(w("night-shift-2"));
    expect(r.warnings).toHaveLength(1);
    expect(fs.statSync(w("night-shift-2")).isDirectory()).toBe(true);
    expect(fs.existsSync(w("night-shift", "nightshift.db"))).toBe(true);
    expect(resolveHome(false, base)).toBe(w("night-shift-2"));
  });
});
