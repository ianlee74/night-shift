import fs from "node:fs";
import path from "node:path";
import { defaultHome, files, homeBase, isLink, isNs1Folder, isNs2Home, isRealDir, legacyHome } from "../shared/home.js";

/**
 * Moves the home from its old name (`night-shift-2`) to its current one (`night-shift`) at app start,
 * leaving a link at the old name so stored absolute paths keep working. A Night Shift 1 folder at the
 * new name is set aside as `night-shift-1`. Plain Node: no Electron import, so tests can load it.
 * Never merges or deletes data; on any failure it keeps using the old folder and tries again next start.
 */

export interface MoveOps {
  rename: (from: string, to: string) => void;
  link: (target: string, at: string) => void;
}

export interface MoveResult {
  home: string;
  moved: boolean;
  parked?: string;
  warnings: string[];
}

const realOps: MoveOps = {
  rename: (a, b) => fs.renameSync(a, b),
  link: (target, at) => fs.symlinkSync(target, at, process.platform === "win32" ? "junction" : "dir"),
};

/** `night-shift-1`, `night-shift-1-2`, ... (`night-shift-1-dev`, `night-shift-1-dev-2`, ... for dev). */
export function freeParkName(base: string, dev: boolean): string {
  const stem = dev ? "night-shift-1-dev" : "night-shift-1";
  let candidate = path.join(base, stem);
  for (let n = 2; fs.existsSync(candidate) || isLink(candidate); n++) candidate = path.join(base, `${stem}-${n}`);
  return candidate;
}

function errText(e: unknown): string {
  const err = e as NodeJS.ErrnoException;
  return err?.code ? `${err.code}: ${err.message}` : String(e);
}

function isEmptyDir(p: string): boolean {
  try {
    return isRealDir(p) && fs.readdirSync(p).length === 0;
  } catch {
    return false;
  }
}

export function moveHome(dev: boolean, base: string = homeBase(), ops: MoveOps = realOps): MoveResult {
  const next = defaultHome(dev, base);
  const old = legacyHome(dev, base);
  const oldName = path.basename(old);
  const nextName = path.basename(next);
  const warnings: string[] = [];
  let parked: string | undefined;

  const finish = (home: string, moved: boolean): MoveResult => {
    if (warnings.length) report(home, warnings);
    return { home, moved, ...(parked ? { parked } : {}), warnings };
  };

  fs.mkdirSync(base, { recursive: true });

  // 1. Set aside Night Shift 1.
  if (isNs1Folder(next)) {
    const target = freeParkName(base, dev);
    try {
      ops.rename(next, target);
      parked = target;
    } catch (e) {
      warnings.push(`Couldn't set aside the Night Shift 1 folder ${nextName} (${errText(e)}); still using ${oldName}.`);
      fs.mkdirSync(old, { recursive: true });
      return finish(old, false);
    }
  }

  // 2. Nothing to move.
  if (isLink(old) || !fs.existsSync(old)) {
    fs.mkdirSync(next, { recursive: true });
    return finish(next, false);
  }
  if (!isRealDir(old)) {
    // A plain file in the way: leave it alone.
    warnings.push(`${oldName} is not a folder; using ${nextName}.`);
    fs.mkdirSync(next, { recursive: true });
    return finish(next, false);
  }

  // 3. Both are homes: never merge.
  if (fs.existsSync(next) && isNs2Home(next)) {
    warnings.push(`Both ${oldName} and ${nextName} hold a Night Shift database; still using ${oldName}. Move or delete one of them.`);
    return finish(old, false);
  }

  // 4. Move.
  if (fs.existsSync(next) || isLink(next)) {
    if (isEmptyDir(next)) {
      try {
        fs.rmdirSync(next);
      } catch (e) {
        warnings.push(`Couldn't replace the empty folder ${nextName} (${errText(e)}); still using ${oldName}.`);
        return finish(old, false);
      }
    } else {
      warnings.push(`${nextName} exists and is not a Night Shift home; still using ${oldName}.`);
      return finish(old, false);
    }
  }
  try {
    ops.rename(old, next);
  } catch (e) {
    warnings.push(`Couldn't move ${oldName} to ${nextName} (${errText(e)}); still using ${oldName}. Will try again at the next start.`);
    return finish(old, false);
  }

  // 5. Leave a link at the old name.
  try {
    ops.link(next, old);
  } catch (e) {
    warnings.push(
      `Moved the home but couldn't leave a link at ${oldName} (${errText(e)}); items already in flight may need a restart.`,
    );
  }
  return finish(next, true);
}

function report(home: string, warnings: string[]): void {
  const stamp = new Date().toISOString();
  for (const w of warnings) console.error(`[home-move] ${w}`);
  try {
    fs.mkdirSync(files.logs(home), { recursive: true });
    fs.appendFileSync(path.join(files.logs(home), "home-move.log"), warnings.map((w) => `${stamp} ${w}\n`).join(""));
  } catch {
    // The log is a courtesy; never fail the start over it.
  }
}
