import { app } from "electron";
import electronUpdater from "electron-updater";

/**
 * Updates: the installed app checks the release feed at start and every six hours, downloads in
 * the background, and installs only while nothing is running (checked every five minutes), then
 * restarts. Development builds never update. Failures (no network, no releases yet) are logged
 * once per check and otherwise ignored.
 */
export function startUpdater(o: { idle: () => Promise<boolean>; log: (m: string) => void; enabled: () => Promise<boolean> }) {
  if (!app.isPackaged) return;
  const { autoUpdater } = electronUpdater;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = null;
  let ready: string | null = null;

  autoUpdater.on("update-downloaded", (info) => {
    ready = info.version;
    o.log(`update ${info.version} downloaded; it installs when nothing is running`);
  });
  autoUpdater.on("error", (e) => o.log(`update check failed: ${e.message.split("\n")[0]}`));

  const check = async () => {
    if (ready || !(await o.enabled())) return;
    try {
      await autoUpdater.checkForUpdates();
    } catch {
      // reported by the error event
    }
  };
  const tryInstall = async () => {
    if (!ready) return;
    if (await o.idle()) {
      o.log(`installing update ${ready}`);
      autoUpdater.quitAndInstall(true, true);
    }
  };
  setTimeout(check, 30_000).unref?.();
  setInterval(check, 6 * 3600_000).unref?.();
  setInterval(tryInstall, 5 * 60_000).unref?.();
}
