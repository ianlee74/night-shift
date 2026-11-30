import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { instanceName, loadAppSettings } from "./appSettings.js";
import { createGitHub } from "./github.js";
import { NightShift } from "./nightShift.js";
import { RateLimitedError } from "./github.js";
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
/** At most four overview refreshes a minute, however often "Refresh now" or a restart asks. */
export const OVERVIEW_MIN_GAP_MS = 15_000;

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
  const refreshOverview = overviewRefresher({
    build: () => buildOverview(loadAppSettings(), gh, login),
    get: () => overview,
    set: (o) => {
      overview = o;
    },
    onError: (e) => store.addEvent({ kind: "error", message: `Overview refresh failed: ${e.message}` }),
  });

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
    // After a rate limit, try again soon after it lifts rather than a full interval later.
    const until = overview?.rateLimitedUntil ? Date.parse(overview.rateLimitedUntil) - Date.now() : NaN;
    const wait = until > 0 && until < REFRESH_MS ? until + 5_000 : REFRESH_MS;
    timer = setTimeout(() => void refreshOverview().finally(schedule), wait + jitter);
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

/**
 * One overview refresh at a time, and none sooner than OVERVIEW_MIN_GAP_MS after the last: a
 * request inside the gap gets the snapshot already held. When GitHub's rate limit stops a refresh,
 * the last good snapshot stays, marked with when the limit lifts.
 */
export function overviewRefresher(d: {
  build: () => Promise<Overview>;
  get: () => Overview | null;
  set: (o: Overview) => void;
  onError: (e: Error) => void;
  now?: () => number;
  minGapMs?: number;
}): () => Promise<void> {
  const now = d.now ?? Date.now;
  const gap = d.minGapMs ?? OVERVIEW_MIN_GAP_MS;
  let refreshing: Promise<void> | null = null;
  let lastStart = -Infinity;
  return () => {
    if (refreshing) return refreshing;
    if (now() - lastStart < gap && d.get()) return Promise.resolve();
    lastStart = now();
    refreshing = d
      .build()
      .then((o) => d.set(o))
      .catch((e: Error) => {
        const prev = d.get();
        if (e instanceof RateLimitedError) {
          d.set({ ...(prev ?? { refreshedAt: new Date(now()).toISOString(), projects: [] }), rateLimitedUntil: e.until.toISOString() });
        }
        d.onError(e);
      })
      .finally(() => {
        refreshing = null;
      });
    return refreshing;
  };
}
