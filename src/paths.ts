import os from "node:os";
import path from "node:path";
import fs from "node:fs";

/**
 * Everything the app keeps on this machine lives under one folder in the user profile, never in a
 * repo (SPEC §9.2). NIGHTSHIFT_HOME overrides it, which the tests use.
 */
export function appHome(): string {
  const override = process.env.NIGHTSHIFT_HOME;
  if (override) return override;
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "night-shift");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "night-shift");
  }
  const base = process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share");
  return path.join(base, "night-shift");
}

export const paths = {
  settings: () => path.join(appHome(), "settings.json"),
  token: () => path.join(appHome(), "install-token"),
  database: () => path.join(appHome(), "nightshift.db"),
  transcripts: () => path.join(appHome(), "transcripts"),
  worktrees: () => path.join(appHome(), "worktrees"),
  screenshots: () => path.join(appHome(), "screenshots"),
  daemonInfo: () => path.join(appHome(), "daemon.json"),
  log: () => path.join(appHome(), "daemon.log"),
};

export function ensureAppHome(): void {
  fs.mkdirSync(appHome(), { recursive: true });
}
