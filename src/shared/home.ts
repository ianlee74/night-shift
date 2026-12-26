import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Night Shift keeps everything on this machine under one folder in the user profile:
 * `night-shift` for the installed app and `night-shift-dev` for development builds.
 *
 * Up to v2.0.8 the folder was `night-shift-2` (`night-shift-2-dev`). The app moves it to the new name
 * at its next start (`moveHome` in `src/main/home-move.ts`) and leaves a link at the old name so work
 * in flight keeps working. A Night Shift 1 folder that already has the name `night-shift` is set aside
 * as `night-shift-1`, never merged into. `resolveHome` is read-only and picks the folder the app uses.
 *
 * `NIGHT_SHIFT_HOME` overrides the folder (tests and side-by-side setups); it is never moved.
 *
 * macOS note: an unpackaged Electron's profile is `~/Library/Application Support/night-shift`, the same
 * path as the installed home. Dev uses `night-shift-dev` and no macOS installed build exists today; a
 * future one must keep its profile out of the home.
 */
export function homeBase(): string {
  if (process.platform === "win32") return process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support");
  return process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share");
}

export function defaultHome(dev: boolean, base: string = homeBase()): string {
  return path.join(base, dev ? "night-shift-dev" : "night-shift");
}

/** The home's name up to v2.0.8. */
export function legacyHome(dev: boolean, base: string = homeBase()): string {
  return path.join(base, dev ? "night-shift-2-dev" : "night-shift-2");
}

export function isLink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** A real directory (not a symlink or junction). */
export function isRealDir(p: string): boolean {
  try {
    const st = fs.lstatSync(p);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

/** A Night Shift 2 home holds `night-shift.db`. */
export function isNs2Home(p: string): boolean {
  return fs.existsSync(path.join(p, "night-shift.db"));
}

/** A Night Shift 1 folder holds `nightshift.db` or `daemon.json`, and no `night-shift.db`. */
export function isNs1Folder(p: string): boolean {
  if (!isRealDir(p) || isNs2Home(p)) return false;
  return fs.existsSync(path.join(p, "nightshift.db")) || fs.existsSync(path.join(p, "daemon.json"));
}

/**
 * Whether the CLI at `fileUrl` belongs to a development build. Like the app's `!app.isPackaged`, only
 * the installed app runs it from inside `app.asar`; from source (tsx) or a plain `out/` build it pairs
 * with the dev app, so it uses the dev home and pipe.
 */
export function cliIsDev(fileUrl: string): boolean {
  return !/[\\/]app\.asar[\\/]/i.test(decodeURIComponent(fileUrl));
}

/** Read-only: the folder the app uses (the CLI never moves anything). */
export function resolveHome(dev: boolean, base: string = homeBase()): string {
  if (process.env.NIGHT_SHIFT_HOME) return process.env.NIGHT_SHIFT_HOME;
  const old = legacyHome(dev, base);
  if (isRealDir(old)) return old;
  if (isNs1Folder(defaultHome(dev, base))) return old;
  return defaultHome(dev, base);
}

/**
 * What a pipe's name starts with (`newPipeName` adds the rest). One per user and home: the default home of a build (under its new or
 * its legacy name) gets the plain name, and any other home gets a short hash of its path, so a test
 * or dev instance never answers for the installed app.
 */
export function pipeName(home: string, dev: boolean): string {
  const user = (os.userInfo().username || "user").replace(/[^\w.-]/g, "_");
  let name = `night-shift-${user}`;
  const h = path.resolve(home).toLowerCase();
  if (h !== path.resolve(defaultHome(dev)).toLowerCase() && h !== path.resolve(legacyHome(dev)).toLowerCase()) {
    name += "-" + createHash("sha256").update(h).digest("hex").slice(0, 10);
  } else if (dev) {
    name += "-dev";
  }
  return process.platform === "win32" ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);
}

/**
 * The pipe an app that is starting serves: a new name each time, which only the home's `pipe` file tells.
 * With a name anyone can work out, another account on this PC could make the pipe first and be sent the token.
 */
export function newPipeName(home: string, dev: boolean): string {
  const id = randomBytes(8).toString("hex");
  const base = pipeName(home, dev);
  return base.endsWith(".sock") ? base.replace(/\.sock$/, `-${id}.sock`) : `${base}-${id}`;
}

/** The pipe of the app that uses this home (the last one that did, when none runs). */
export function currentPipe(home: string, dev: boolean): string {
  try {
    const p = fs.readFileSync(files.pipe(home), "utf8").trim();
    if (p) return p;
  } catch {}
  return pipeName(home, dev);
}

export const files = {
  /** The name of the pipe the running app serves. */
  pipe: (home: string) => path.join(home, "pipe"),
  token: (home: string) => path.join(home, "install-token"),
  database: (home: string) => path.join(home, "night-shift.db"),
  logs: (home: string) => path.join(home, "logs"),
  secrets: (home: string) => path.join(home, "secrets.json"),
  windowState: (home: string) => path.join(home, "window-state.json"),
  update: (home: string) => path.join(home, "update.json"),
  modules: (home: string) => path.join(home, "modules"),
  reports: (home: string) => path.join(home, "reports"),
  updateBackups: (home: string) => path.join(home, "update-backups"),
};
