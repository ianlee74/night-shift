import fs from "node:fs";
import path from "node:path";
import type { Store } from "./store.js";

/**
 * Empty-folder clean-up for `<home>/workspaces`. Only empty directories are ever removed (never
 * recursively, never through links), so a kept worktree or a step's files are safe.
 */

/** Removes `dir` and every empty folder under it, deepest first. Returns whether `dir` is gone. */
export function removeEmptyDirs(dir: string): boolean {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(dir);
  } catch {
    return true; // already gone
  }
  if (!st.isDirectory()) return false; // a file, symlink or junction: leave alone
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return false;
  }
  for (const n of names) removeEmptyDirs(path.join(dir, n));
  try {
    fs.rmdirSync(dir);
    return true;
  } catch {
    return false;
  }
}

/** Removes `dir` only if it is an empty plain directory. */
export function removeIfEmpty(dir: string): boolean {
  try {
    if (!fs.lstatSync(dir).isDirectory()) return false;
    fs.rmdirSync(dir);
    return true;
  } catch {
    return false;
  }
}

/**
 * Sweeps `<home>/workspaces/<work id>` of finished (done or cancelled) or unknown items. Failed and busy
 * items, and names that aren't work ids, are skipped.
 */
export function pruneWorkspaceFolders(s: Store, home: string, busy: (id: number) => boolean = () => false): { removed: number } {
  const out = { removed: 0 };
  const root = path.resolve(home, "workspaces");
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (!e.isDirectory() || !/^\d+$/.test(e.name)) continue;
    const id = Number(e.name);
    const w = s.work(id);
    if (w && w.stage !== "done" && w.stage !== "cancelled") continue;
    if (busy(id)) continue;
    const dir = path.resolve(root, e.name);
    if (path.dirname(dir) !== root) continue;
    if (removeEmptyDirs(dir)) out.removed++;
  }
  return out;
}
