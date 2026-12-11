import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";

/**
 * Night Shift 2 keeps everything on this machine under one folder in the user profile. It is a
 * different folder from Night Shift 1's (`night-shift`), so the two never share settings, tokens or
 * a database; importing Night Shift 1 is an explicit step.
 *
 * `NIGHT_SHIFT_HOME` overrides the folder (tests and side-by-side setups). Development builds use
 * their own default folder so a dev run never touches the installed app's data.
 */
export function defaultHome(dev: boolean): string {
  const name = dev ? "night-shift-2-dev" : "night-shift-2";
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
    return path.join(base, name);
  }
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", name);
  return path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"), name);
}

/**
 * Whether the CLI at `fileUrl` belongs to a development build. Like the app's `!app.isPackaged`, only
 * the installed app runs it from inside `app.asar`; from source (tsx) or a plain `out/` build it pairs
 * with the dev app, so it uses the dev home and pipe.
 */
export function cliIsDev(fileUrl: string): boolean {
  return !/[\\/]app\.asar[\\/]/i.test(decodeURIComponent(fileUrl));
}

export function resolveHome(dev: boolean): string {
  return process.env.NIGHT_SHIFT_HOME || defaultHome(dev);
}

/**
 * The pipe the CLI talks to. One per user and home: the default home of a build gets the plain
 * name, and any other home gets a short hash of its path, so a test or dev instance never answers
 * for the installed app.
 */
export function pipeName(home: string, dev: boolean): string {
  const user = (os.userInfo().username || "user").replace(/[^\w.-]/g, "_");
  let name = `night-shift-${user}`;
  if (path.resolve(home).toLowerCase() !== path.resolve(defaultHome(dev)).toLowerCase()) {
    name += "-" + createHash("sha256").update(path.resolve(home).toLowerCase()).digest("hex").slice(0, 10);
  } else if (dev) {
    name += "-dev";
  }
  return process.platform === "win32" ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);
}

export const files = {
  token: (home: string) => path.join(home, "install-token"),
  database: (home: string) => path.join(home, "night-shift.db"),
  logs: (home: string) => path.join(home, "logs"),
  secrets: (home: string) => path.join(home, "secrets.json"),
  windowState: (home: string) => path.join(home, "window-state.json"),
  modules: (home: string) => path.join(home, "modules"),
  reports: (home: string) => path.join(home, "reports"),
};
