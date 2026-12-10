import type { UpdateState } from "../shared/update.js";

/** The part of electron-updater's `autoUpdater` the controller uses (injected, so tests need no Electron). */
export interface UpdaterLike {
  autoDownload: boolean;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(silent: boolean, runAfter: boolean): void;
  on(event: string, fn: (...a: any[]) => void): unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export type RunningStep = { title: string; stage: string };

export interface UpdateDeps {
  idle(): Promise<boolean>;
  enabled(): Promise<boolean>;
  running(): Promise<RunningStep[]>;
  /** Ask whether to update while these steps run. */
  confirm(running: RunningStep[]): Promise<boolean>;
  publish(state: UpdateState): void;
  log(m: string): void;
  /** Called just before the installer starts, so nothing can cancel the quit. */
  beforeInstall(): void;
  /** Called when the installer didn't start. */
  installFailed?(): void;
}

const msg = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0] ?? "";

/** The update state machine: background checks and downloads, and the title bar's Update Now. */
export class UpdateController {
  private s: UpdateState = { phase: "none" };

  constructor(
    private u: UpdaterLike,
    private d: UpdateDeps,
  ) {
    u.on("update-available", (info: { version: string }) => this.onAvailable(info));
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

  onAvailable(info: { version: string }) {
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

  async check() {
    const s = this.s;
    if (s.phase === "downloading" || s.phase === "ready" || s.phase === "installing") return;
    if (s.phase === "error" && s.downloaded) return;
    this.u.autoDownload = await this.d.enabled();
    try {
      await this.u.checkForUpdates();
    } catch {
      // reported by the error event
    }
  }

  async tryInstall() {
    if (this.s.phase !== "ready") return;
    if (!(await this.d.enabled())) return;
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
    if (running.length && !(await this.d.confirm(running))) return this.s;
    const now = this.s;
    if (now.phase === "ready" || (now.phase === "error" && now.downloaded)) {
      this.start(now.version);
      return this.s;
    }
    if (now.phase === "none" || now.phase === "installing" || (now.phase === "downloading" && now.installAfter)) return this.s;
    this.set({ phase: "downloading", version: now.version, percent: now.phase === "downloading" ? now.percent : 0, installAfter: true });
    void this.download();
    return this.s;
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

  private start(version: string) {
    if (this.s.phase === "installing") return;
    this.d.beforeInstall();
    this.set({ phase: "installing", version });
    try {
      this.u.quitAndInstall(true, true);
    } catch (e) {
      this.onError(e);
    }
  }
}
