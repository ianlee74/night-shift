import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { instanceName, loadAppSettings } from "./appSettings.js";
import { createGitHub } from "./github.js";
import { NightShift } from "./nightShift.js";
import { buildOverview, type Overview } from "./overview.js";
import { ensureAppHome, paths } from "./paths.js";
import { ClaudeRunner } from "./runner.js";
import { buildServer, readOrCreateToken } from "./server.js";
import { Store } from "./store.js";

export interface DaemonInfo {
  pid: number;
  port: number;
  startedAt: string;
  instance: string;
}

const REFRESH_MS = 5 * 60_000;

/** Runs the daemon in this process until it is shut down. */
export async function runDaemon(): Promise<void> {
  ensureAppHome();
  const settings = loadAppSettings();
  const port = settings.daemon.port;
  const token = readOrCreateToken(paths.token());
  const store = new Store(paths.database());
  const interrupted = store.markInterrupted();

  const gh = await createGitHub().catch(() => null);
  const login = gh ? await gh.viewerLogin().catch(() => undefined) : undefined;
  const instance = instanceName(settings, login);
  const startedAt = new Date().toISOString();
  store.addEvent({ kind: "daemon", message: `Daemon started as ${instance}` });
  if (interrupted) store.addEvent({ kind: "daemon", message: `${interrupted} run(s) marked interrupted` });

  let overview: Overview | null = null;
  let refreshing: Promise<void> | null = null;
  const refreshOverview = () => {
    refreshing ??= buildOverview(loadAppSettings())
      .then((o) => {
        overview = o;
      })
      .catch((e: Error) => {
        store.addEvent({ kind: "error", message: `Overview refresh failed: ${e.message}` });
      })
      .finally(() => {
        refreshing = null;
      });
    return refreshing;
  };

  // The scheduler needs a signed-in gh; without one the daemon still serves the read-only views.
  let nightShift: NightShift | null = null;
  if (gh && login) {
    nightShift = new NightShift({
      store,
      gh,
      runner: new ClaudeRunner({ auth: () => nightShift?.engine.d.settings().provider.auth ?? settings.provider.auth }),
      instance,
      login,
      log: (m) => store.addEvent({ kind: "log", message: m.slice(0, 500) }),
    });
  } else {
    store.addEvent({ kind: "error", message: "GitHub CLI is not signed in; jobs are off until `gh auth login` and a restart." });
  }

  let timer: NodeJS.Timeout | undefined;
  const schedule = () => {
    // Jitter so instances on one project don't poll in lockstep (SPEC §2.2).
    const jitter = Math.floor(Math.random() * 30_000);
    timer = setTimeout(() => void refreshOverview().finally(schedule), REFRESH_MS + jitter);
  };

  const uiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "ui", "dist");
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    if (timer) clearTimeout(timer);
    nightShift?.stop();
    void app.close().finally(() => {
      store.addEvent({ kind: "daemon", message: "Daemon stopped" });
      store.close();
      try {
        fs.rmSync(paths.daemonInfo(), { force: true });
      } catch {}
      process.exit(0);
    });
  };

  const app = await buildServer({
    store,
    token,
    port,
    instance,
    startedAt,
    getOverview: () => overview,
    refreshOverview,
    shutdown,
    uiDir,
    nightShift,
  });
  await app.listen({ host: "127.0.0.1", port });

  const info: DaemonInfo = { pid: process.pid, port, startedAt, instance };
  fs.writeFileSync(paths.daemonInfo(), JSON.stringify(info, null, 2));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  void refreshOverview().finally(schedule);
  nightShift?.start();
}

export function readDaemonInfo(): DaemonInfo | null {
  try {
    return JSON.parse(fs.readFileSync(paths.daemonInfo(), "utf8")) as DaemonInfo;
  } catch {
    return null;
  }
}
