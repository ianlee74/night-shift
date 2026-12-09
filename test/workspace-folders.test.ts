import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Store } from "../src/core/store.js";
import { pruneWorkspaceFolders, removeEmptyDirs } from "../src/core/workspace-folders.js";

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
});
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ns-wsf-"));
  dirs.push(d);
  return d;
};
const store = (stages: Record<number, string>) => ({ work: (id: number) => (stages[id] ? { stage: stages[id] } : undefined) }) as unknown as Store;

describe("removeEmptyDirs", () => {
  it("removes a nested empty tree", () => {
    const h = tmp();
    fs.mkdirSync(path.join(h, "1", "a"), { recursive: true });
    fs.mkdirSync(path.join(h, "1", "b", "c"), { recursive: true });
    expect(removeEmptyDirs(path.join(h, "1"))).toBe(true);
    expect(fs.existsSync(path.join(h, "1"))).toBe(false);
  });
  it("keeps a file and its ancestors", () => {
    const h = tmp();
    fs.mkdirSync(path.join(h, "1", "a", "b"), { recursive: true });
    fs.mkdirSync(path.join(h, "1", "e"), { recursive: true });
    fs.writeFileSync(path.join(h, "1", "a", "b", "f.md"), "x");
    expect(removeEmptyDirs(path.join(h, "1"))).toBe(false);
    expect(fs.existsSync(path.join(h, "1", "a", "b", "f.md"))).toBe(true);
    expect(fs.existsSync(path.join(h, "1", "e"))).toBe(false);
  });
  it("doesn't follow links", () => {
    const h = tmp();
    const out = path.join(h, "outside", "empty");
    fs.mkdirSync(out, { recursive: true });
    fs.mkdirSync(path.join(h, "1"), { recursive: true });
    try {
      fs.symlinkSync(path.join(h, "outside"), path.join(h, "1", "link"), "junction");
    } catch {
      return;
    }
    expect(removeEmptyDirs(path.join(h, "1"))).toBe(false);
    expect(fs.existsSync(out)).toBe(true);
  });
  it("is a no-op for a missing dir", () => {
    expect(removeEmptyDirs(path.join(tmp(), "nope"))).toBe(true);
  });
});

describe("pruneWorkspaceFolders", () => {
  it("removes finished, cancelled and unknown items' empty folders only", () => {
    const h = tmp();
    const ws = path.join(h, "workspaces");
    for (const n of ["1", "2", "3", "4", "5", "6", "try", "foo"]) fs.mkdirSync(path.join(ws, n, "s"), { recursive: true });
    fs.writeFileSync(path.join(ws, "6", "s", "notes.md"), "x");
    const r = pruneWorkspaceFolders(store({ 1: "done", 2: "cancelled", 4: "failed", 5: "done", 6: "done" }), h, (id) => id === 5);
    expect(r.removed).toBe(3); // 1, 2, 3 (no row)
    const left = fs.readdirSync(ws).sort();
    expect(left).toEqual(["4", "5", "6", "foo", "try"]);
    expect(fs.existsSync(path.join(ws, "6", "s", "notes.md"))).toBe(true);
  });
  it("is fine without a workspaces folder", () => {
    expect(pruneWorkspaceFolders(store({}), tmp()).removed).toBe(0);
  });
});
