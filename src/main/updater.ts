import { app } from "electron";
import electronUpdater from "electron-updater";
import { UpdateController, type UpdateDeps } from "./update-state.js";

/**
 * Updates: the installed app checks the release feed 5 seconds after it starts and every
 * hour, whether or not **Update automatically** is on (Settings → App has Check for updates, and
 * About has Update now, which checks and installs straight away). A found version is remembered in `update.json`; if Night Shift
 * quits before installing it, the next start asks Update now or Later. When Update automatically
 * is on (it is off by default), the update downloads in the background and installs while nothing is running (checked
 * every five minutes), then restarts. When it is off, nothing downloads or installs until Update
 * Now in the title bar (or the startup prompt) is used, which installs immediately. Before any
 * install (including install on quit) the database is copied to `update-backups/`. Development
 * builds never update (returns null). Failures (no network, no releases yet) are logged and
 * otherwise ignored.
 */
export function startUpdater(o: UpdateDeps): UpdateController | null {
  if (!app.isPackaged) return null;
  const { autoUpdater } = electronUpdater;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = null;
  const c = new UpdateController(autoUpdater, o);
  const first = async () => {
    const r = await c.check();
    // The engine wasn't ready to say whether updates are on: try again until a check runs.
    if (r.result === "error" && /engine isn't ready/.test(r.message)) setTimeout(() => void first(), 30_000).unref?.();
  };
  setTimeout(() => void first(), 5_000).unref?.();
  setInterval(() => void c.check(), 3600_000).unref?.();
  setInterval(() => void c.tryInstall(), 5 * 60_000).unref?.();
  return c;
}
