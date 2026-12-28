import { compareVersions } from "../shared/release.js";
import type { CheckResult, UpdateNowResult, UpdateState } from "../shared/update.js";

/** The part of electron-updater's `autoUpdater` the controller uses (injected, so tests need no Electron). */
export interface UpdaterLike {
  autoDownload: boolean;
  /** Whether a downloaded update installs when the app quits. */
  autoInstallOnAppQuit?: boolean;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(silent: boolean, runAfter: boolean): void;
  on(event: string, fn: (...a: any[]) => void): unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export type RunningStep = { title: string; stage: string };

/** The versions remembered across restarts (`update.json`). */
export type UpdateMemory = { pending?: string; declined?: string };

export interface UpdateDeps {
  idle(): Promise<boolean>;
  /** Whether Update automatically is on; null when the engine can't say (it isn't ready). */
  enabled(): Promise<boolean | null>;
  /** The running app's version (app.getVersion()). */
  current: string;
  /** The versions remembered across restarts. */
  memory: { get(): UpdateMemory; set(m: UpdateMemory): void };
  /** The startup prompt: true for Update now. `running` is listed in it when not empty. */
  ask(version: string, running: RunningStep[]): Promise<boolean>;
  running(): Promise<RunningStep[]>;
  /** Ask whether to update while these steps run. */
  confirm(running: RunningStep[]): Promise<boolean>;
  /** Whether the window holds changes that aren't saved: then Update now asks too. */
  unsaved?(): boolean;
  publish(state: UpdateState): void;
  log(m: string): void;
  /** Saves a copy of the database before an update installs; returns the file's path. May throw. */
  backup(): string;
  /** Called just before the installer starts, so nothing can cancel the quit. */
  beforeInstall(): void;
  /** Stops the engine, after which nothing runs any more. */
  stopEngine?(): Promise<void>;
  /** Called when the installer didn't start. */
  installFailed?(): void;
}

const msg = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0]!;

/** True when `a` is a newer plain X.Y.Z than `b`; false when either isn't plain. */
function newer(a: string, b: string): boolean {
  try {
    return compareVersions(a, b) > 0;
  } catch {
    return false;
  }
}

/** The update state machine: background checks and downloads, and the title bar's Update Now. */
export class UpdateController {
  private s: UpdateState = { phase: "none" };
  private mem: UpdateMemory;
  private promptDue: boolean;
  private prompted = false;
  private inflight: Promise<CheckResult> | null = null;
  private checking = false;
  private outcome: CheckResult | null = null;
  private backedUp = false;

  constructor(
    private u: UpdaterLike,
    private d: UpdateDeps,
  ) {
    const m = { ...d.memory.get() };
    let changed = false;
    if (m.pending !== undefined && !newer(m.pending, d.current)) {
      delete m.pending;
      changed = true;
    }
    if (m.declined !== undefined && !newer(m.declined, d.current)) {
      delete m.declined;
      changed = true;
    }
    this.mem = m;
    if (changed) d.memory.set(m);
    this.promptDue = m.pending !== undefined;
    u.on("update-available", (info: { version: string }) => this.onAvailable(info));
    u.on("update-not-available", () => this.onNotAvailable());
    u.on("download-progress", (p: { percent: number }) => this.onProgress(p));
    u.on("update-downloaded", (info: { version: string }) => this.onDownloaded(info));
    u.on("error", (e: Error) => this.onError(e));
  }

  state(): UpdateState {
    return this.s;
  }

  private set(s: UpdateState) {
    this.s = s;
    this.d.publish(s);
  }

  private remember(m: UpdateMemory) {
    this.mem = m;
    this.d.memory.set(m);
  }

  onNotAvailable() {
    if (this.checking) this.outcome = { result: "up-to-date", current: this.d.current };
    if (this.mem.pending !== undefined) {
      const { pending: _p, ...rest } = this.mem;
      this.remember(rest);
    }
  }

  onAvailable(info: { version: string }) {
    if (this.checking) this.outcome = { result: "available", version: info.version };
    if (info.version !== this.mem.pending) this.remember({ ...this.mem, pending: info.version });
    this.applyAvailable(info);
    this.maybePrompt(info.version);
  }

  /** The startup prompt, once per run, when the app quit last time with an update it hadn't installed. */
  private maybePrompt(version: string) {
    if (!this.promptDue || this.prompted) return;
    if (this.mem.declined !== undefined && !newer(version, this.mem.declined)) return;
    const s = this.s;
    if (!(s.phase === "available" || (s.phase === "downloading" && !s.installAfter))) return;
    this.prompted = true;
    void this.prompt(version);
  }

  private async prompt(version: string) {
    try {
      const yes = await this.d.ask(version, await this.d.running());
      if (this.s.phase === "installing") return;
      if (yes) this.installConfirmed();
      else this.remember({ ...this.mem, declined: version });
    } catch (e) {
      this.d.log(`update prompt failed: ${msg(e)}`);
    }
  }

  private applyAvailable(info: { version: string }) {
    const s = this.s;
    if (s.phase === "ready" || s.phase === "installing") return;
    if (s.phase === "downloading" && s.installAfter) return;
    if (this.u.autoDownload) {
      if (s.phase === "downloading" && s.version === info.version) return;
      this.set({ phase: "downloading", version: info.version, percent: 0, installAfter: false });
    } else if (!(s.phase === "available" && s.version === info.version)) {
      this.set({ phase: "available", version: info.version });
    }
  }

  onProgress(p: { percent: number }) {
    const s = this.s;
    if (s.phase !== "downloading") return;
    const percent = Math.round(p.percent);
    if (percent === s.percent) return;
    this.set({ ...s, percent });
  }

  onDownloaded(info: { version: string }) {
    const s = this.s;
    if (s.phase === "installing") return;
    if (s.phase === "downloading" && s.installAfter) this.start(info.version);
    else {
      this.set({ phase: "ready", version: info.version });
      this.d.log(`update ${info.version} downloaded`);
    }
  }

  onError(e: unknown) {
    const m = msg(e);
    if (this.checking && !this.outcome) this.outcome = { result: "error", message: m };
    const s = this.s;
    if (s.phase === "installing") {
      this.d.installFailed?.();
      this.set({ phase: "error", version: s.version, message: m, downloaded: true });
    } else if (s.phase === "downloading" && s.installAfter) {
      this.set({ phase: "error", version: s.version, message: m, downloaded: false });
    } else if (s.phase === "downloading") {
      this.d.log(`update download failed: ${m}`);
      this.set({ phase: "available", version: s.version });
    } else this.d.log(`update check failed: ${m}`);
  }

  /** Checks the feed. The result comes from the events fired during the check. */
  check(_o?: { manual?: boolean }): Promise<CheckResult> {
    const s = this.s;
    if (s.phase === "downloading" || s.phase === "ready" || s.phase === "installing" || (s.phase === "error" && s.downloaded)) {
      return Promise.resolve({ result: "available", version: s.version });
    }
    this.inflight ??= this.runCheck().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async runCheck(): Promise<CheckResult> {
    const auto = await this.d.enabled();
    if (auto === null) {
      this.d.log("update check skipped: the engine isn't ready");
      return { result: "error", message: "The engine isn't ready yet." };
    }
    this.u.autoDownload = auto;
    this.outcome = null;
    this.checking = true;
    try {
      await this.u.checkForUpdates();
    } catch (e) {
      this.outcome ??= { result: "error", message: msg(e) };
    } finally {
      this.checking = false;
    }
    const r: CheckResult = this.outcome ?? { result: "unavailable" };
    this.outcome = null;
    return r;
  }

  async tryInstall() {
    if (this.s.phase !== "ready") return;
    if (!(await this.d.enabled())) return; // off, or null (not ready)
    if (!(await this.d.idle())) return;
    const s = this.s;
    if (s.phase !== "ready") return;
    this.d.log(`installing update ${s.version}`);
    this.start(s.version);
  }

  /** The title bar button: update now, asking first when steps are running. */
  async install(): Promise<UpdateState> {
    const s = this.s;
    if (s.phase === "none" || s.phase === "installing" || (s.phase === "downloading" && s.installAfter)) return this.s;
    const running = await this.d.running();
    if ((running.length || this.d.unsaved?.()) && !(await this.d.confirm(running))) return this.s;
    this.installConfirmed();
    return this.s;
  }

  /** Settings' Update now: check the feed, and when a newer version is found update to it straight away. */
  async updateNow(): Promise<UpdateNowResult> {
    const r = await this.check({ manual: true });
    if (r.result !== "available") return r;
    const s = await this.install();
    if (s.phase === "installing" || (s.phase === "downloading" && s.installAfter)) return { result: "updating", version: s.version };
    if (s.phase === "error") return { result: "error", message: s.message };
    return { result: "cancelled", version: r.version };
  }

  /** Update now, already confirmed: install if downloaded, else download then install. */
  private installConfirmed() {
    const now = this.s;
    if (now.phase === "ready" || (now.phase === "error" && now.downloaded)) {
      this.start(now.version);
      return;
    }
    if (now.phase === "none" || now.phase === "installing" || (now.phase === "downloading" && now.installAfter)) return;
    this.set({ phase: "downloading", version: now.version, percent: now.phase === "downloading" ? now.percent : 0, installAfter: true });
    void this.download();
  }

  private async download() {
    try {
      try {
        await this.u.downloadUpdate();
      } catch (e) {
        if (!/check update first/i.test(msg(e))) throw e;
        await this.u.checkForUpdates();
        await this.u.downloadUpdate();
      }
    } catch (e) {
      if (this.s.phase === "downloading" && this.s.installAfter) this.onError(e);
    }
  }

  /** Saves a copy of the database; a failure is logged and never stops the update. */
  private takeBackup() {
    try {
      this.d.log(`update backup saved: ${this.d.backup()}`);
      this.backedUp = true;
    } catch (e) {
      this.d.log(`update backup failed: ${msg(e)}`);
    }
  }

  /**
   * Called when Night Shift is about to quit. A downloaded update installs then, so the database is
   * copied first; with Update automatically off (or not known) it doesn't, unless the owner had said to install it.
   */
  async beforeQuit() {
    const s = this.s;
    if (s.phase === "ready") {
      // Off until the engine says it's on: quitting doesn't wait long for the answer.
      this.u.autoInstallOnAppQuit = false;
      const on = await this.d.enabled().catch(() => null);
      if (!on) return this.d.log(`update ${s.version} not installed: ${on === null ? "the engine couldn't say whether Update automatically is on" : "Update automatically is off"}`);
      this.u.autoInstallOnAppQuit = true;
    }
    if (this.backedUp) return;
    if (s.phase === "ready" || (s.phase === "error" && s.downloaded)) this.takeBackup();
  }

  private start(version: string) {
    if (this.s.phase === "installing") return;
    if (!this.backedUp) this.takeBackup();
    this.d.beforeInstall();
    this.set({ phase: "installing", version });
    const install = () => {
      try {
        this.u.quitAndInstall(true, true);
      } catch (e) {
        this.onError(e);
      }
    };
    const stopped = this.d.stopEngine?.();
    if (stopped) void stopped.catch(() => {}).then(install);
    else install();
  }
}
