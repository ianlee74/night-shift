import { app } from "electron";
import electronUpdater from "electron-updater";
import { UpdateController, type UpdateDeps } from "./update-state.js";

/**
 * Updates: the installed app checks the release feed at start and every six hours, whether or not
 * **Update automatically** is on. When it is on, the update downloads in the background and
 * installs while nothing is running (checked every five minutes), then restarts. When it is off,
 * nothing downloads or installs until Update Now in the title bar is pressed, which installs
 * immediately. Development builds never update (returns null). Failures (no network, no releases
 * yet) are logged and otherwise ignored.
 */
export function startUpdater(o: UpdateDeps): UpdateController | null {
  if (!app.isPackaged) return null;
  const { autoUpdater } = electronUpdater;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = null;
  const c = new UpdateController(autoUpdater, o);
  const check = () => void c.check();
  setTimeout(check, 30_000).unref?.();
  setInterval(check, 6 * 3600_000).unref?.();
  setInterval(() => void c.tryInstall(), 5 * 60_000).unref?.();
  return c;
}
