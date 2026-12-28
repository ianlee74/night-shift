import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { UpdateController } from "../src/main/update-state.js";
import type { UpdateState } from "../src/shared/update.js";

type Mem = { pending?: string; declined?: string };

function setup(
  o: { auto?: boolean | null; idle?: boolean; running?: number; confirm?: boolean; current?: string; memory?: Mem; ask?: boolean; backup?: () => string; enabled?: () => Promise<boolean>; stopEngine?: () => Promise<void> } = {},
) {
  const order: string[] = [];
  const ev = new EventEmitter();
  const u = Object.assign(ev, {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    checkForUpdates: vi.fn(async (): Promise<unknown> => undefined),
    downloadUpdate: vi.fn(async () => undefined),
    quitAndInstall: vi.fn(() => void order.push("quitAndInstall")),
  });
  const published: UpdateState[] = [];
  let stored: Mem = { ...o.memory };
  const writes: Mem[] = [];
  const d = {
    idle: vi.fn(async () => o.idle ?? true),
    enabled: vi.fn(o.enabled ?? (async () => (o.auto === undefined ? true : o.auto))),
    ...(o.stopEngine ? { stopEngine: o.stopEngine } : {}),
    current: o.current ?? "1.0.0",
    memory: {
      get: () => stored,
      set: (m: Mem) => {
        stored = { ...m };
        writes.push({ ...m });
      },
    },
    ask: vi.fn(async (_v: string, _r: unknown[]) => o.ask ?? true),
    running: vi.fn(async () => Array.from({ length: o.running ?? 0 }, (_, i) => ({ title: `s${i}`, stage: "build" }))),
    confirm: vi.fn(async () => o.confirm ?? true),
    publish: (s: UpdateState) => void published.push(s),
    log: vi.fn(),
    backup: vi.fn(
      o.backup ??
        (() => {
          order.push("backup");
          return "/b/x.db";
        }),
    ),
    beforeInstall: vi.fn(() => void order.push("beforeInstall")),
    installFailed: vi.fn(),
  };
  const c = new UpdateController(u, d);
  return { c, u, d, published, ev, order, mem: () => stored, writes };
}
const flush = () => new Promise((r) => setTimeout(r, 0));
const avail = (s: ReturnType<typeof setup>) => s.ev.emit("update-available", { version: "2.0.0" });

describe("UpdateController", () => {
  it("auto on: update-available starts a background download", async () => {
    const s = setup();
    await s.c.check();
    avail(s);
    expect(s.c.state()).toEqual({ phase: "downloading", version: "2.0.0", percent: 0, installAfter: false });
  });

  it("auto off: checks anyway, sets autoDownload false, and only shows available", async () => {
    const s = setup({ auto: false });
    await s.c.check();
    expect(s.u.checkForUpdates).toHaveBeenCalled();
    expect(s.u.autoDownload).toBe(false);
    avail(s);
    expect(s.c.state()).toEqual({ phase: "available", version: "2.0.0" });
    expect(s.u.downloadUpdate).not.toHaveBeenCalled();
  });

  it("skips checks while downloading, ready or installing", async () => {
    const s = setup();
    avail(s);
    await s.c.check();
    s.ev.emit("update-downloaded", { version: "2.0.0" });
    await s.c.check();
    await s.c.install();
    await s.c.check();
    expect(s.u.checkForUpdates).not.toHaveBeenCalled();
  });

  it("publishes progress only when the whole percent changes", () => {
    const s = setup();
    avail(s);
    s.published.length = 0;
    for (const p of [0.2, 0.4, 1.1, 1.3, 2.0]) s.ev.emit("download-progress", { percent: p });
    expect(s.published.map((x) => (x as { percent: number }).percent)).toEqual([1, 2]);
  });

  it("downloaded without a click is ready; idle install only with auto on", async () => {
    const s = setup({ auto: false });
    avail(s);
    s.ev.emit("update-downloaded", { version: "2.0.0" });
    expect(s.c.state().phase).toBe("ready");
    await s.c.tryInstall();
    expect(s.u.quitAndInstall).not.toHaveBeenCalled();

    const t = setup({ idle: false });
    t.ev.emit("update-downloaded", { version: "2.0.0" });
    await t.c.tryInstall();
    expect(t.u.quitAndInstall).not.toHaveBeenCalled();
    const v = setup();
    v.ev.emit("update-downloaded", { version: "2.0.0" });
    await v.c.tryInstall();
    expect(v.u.quitAndInstall).toHaveBeenCalledWith(true, true);
  });

  it("install from ready with nothing running: no confirm, installs once", async () => {
    const s = setup();
    s.ev.emit("update-downloaded", { version: "2.0.0" });
    await s.c.install();
    await s.c.install();
    expect(s.d.confirm).not.toHaveBeenCalled();
    expect(s.d.beforeInstall).toHaveBeenCalledTimes(1);
    expect(s.c.state().phase).toBe("installing");
    expect(s.published.at(-1)?.phase).toBe("installing");
    expect(s.u.quitAndInstall).toHaveBeenCalledTimes(1);
    expect(s.u.quitAndInstall).toHaveBeenCalledWith(true, true);
  });

  it("asks before it closes a window with unsaved changes, though nothing runs", async () => {
    const s = setup({ confirm: false });
    Object.assign(s.d, { unsaved: () => true });
    s.ev.emit("update-downloaded", { version: "2.0.0" });
    await s.c.install();
    expect(s.d.confirm).toHaveBeenCalledWith([]);
    expect(s.u.quitAndInstall).not.toHaveBeenCalled();
  });

  it("declined confirm leaves everything alone", async () => {
    const s = setup({ running: 2, confirm: false });
    s.ev.emit("update-downloaded", { version: "2.0.0" });
    const before = s.c.state();
    expect(await s.c.install()).toEqual(before);
    expect(s.d.confirm).toHaveBeenCalled();
    expect(s.u.quitAndInstall).not.toHaveBeenCalled();
  });

  it("install from available downloads, then installs without a second confirm", async () => {
    const s = setup({ auto: false, running: 1 });
    await s.c.check();
    avail(s);
    const r = await s.c.install();
    expect(r).toMatchObject({ phase: "downloading", installAfter: true });
    expect(s.u.downloadUpdate).toHaveBeenCalledTimes(1);
    s.ev.emit("update-downloaded", { version: "2.0.0" });
    expect(s.u.quitAndInstall).toHaveBeenCalledTimes(1);
    expect(s.d.confirm).toHaveBeenCalledTimes(1);
  });

  it("install twice while downloading downloads once; idle ticks do nothing", async () => {
    const s = setup({ auto: false });
    avail(s);
    await s.c.install();
    await s.c.install();
    expect(s.u.downloadUpdate).toHaveBeenCalledTimes(1);
    await s.c.tryInstall();
    expect(s.u.quitAndInstall).not.toHaveBeenCalled();
    s.ev.emit("update-downloaded", { version: "2.0.0" });
    await s.c.tryInstall();
    expect(s.u.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it("a click joins a running background download", async () => {
    const s = setup();
    avail(s);
    await s.c.install();
    expect(s.u.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(s.c.state()).toMatchObject({ phase: "downloading", installAfter: true });
  });

  it("errors: click-started shows error and retries; background ones are only logged", async () => {
    const s = setup({ auto: false });
    s.ev.emit("error", new Error("offline"));
    expect(s.c.state().phase).toBe("none");
    expect(s.d.log).toHaveBeenCalled();
    avail(s);
    await s.c.install();
    s.ev.emit("error", new Error("boom"));
    expect(s.c.state()).toMatchObject({ phase: "error", message: "boom", downloaded: false });
    await s.c.install();
    expect(s.u.downloadUpdate).toHaveBeenCalledTimes(2);
    expect(s.c.state()).toMatchObject({ phase: "downloading", installAfter: true });
  });

  it("a failed background download goes back to available", () => {
    const s = setup();
    avail(s);
    s.ev.emit("error", new Error("x"));
    expect(s.c.state()).toEqual({ phase: "available", version: "2.0.0" });
  });

  it("a failed install goes back to error with downloaded", async () => {
    const s = setup();
    s.ev.emit("update-downloaded", { version: "2.0.0" });
    await s.c.install();
    s.ev.emit("error", new Error("no installer"));
    expect(s.c.state()).toMatchObject({ phase: "error", downloaded: true });
    expect(s.d.installFailed).toHaveBeenCalled();
  });

  it("download rejecting with no finished check checks then downloads again", async () => {
    const s = setup({ auto: false });
    avail(s);
    s.u.downloadUpdate.mockRejectedValueOnce(new Error("Please check update first"));
    await s.c.install();
    await vi.waitFor(() => expect(s.u.downloadUpdate).toHaveBeenCalledTimes(2));
    expect(s.u.checkForUpdates).toHaveBeenCalledTimes(1);
  });
});

describe("UpdateController checks", () => {
  it("returns up-to-date on update-not-available", async () => {
    const s = setup({ current: "1.0.0" });
    s.u.checkForUpdates.mockImplementationOnce(async () => void s.ev.emit("update-not-available", {}));
    expect(await s.c.check()).toEqual({ result: "up-to-date", current: "1.0.0" });
  });

  it("returns available or the error, and never publishes a check error", async () => {
    const s = setup({ auto: false });
    s.u.checkForUpdates.mockImplementationOnce(async () => void avail(s));
    expect(await s.c.check({ manual: true })).toEqual({ result: "available", version: "2.0.0" });
    const t = setup();
    t.u.checkForUpdates.mockImplementationOnce(async () => void t.ev.emit("error", new Error("offline\nmore")));
    expect(await t.c.check()).toEqual({ result: "error", message: "offline" });
    expect(t.published).toEqual([]);
    expect(t.c.state().phase).toBe("none");
    const v = setup();
    v.u.checkForUpdates.mockRejectedValueOnce(new Error("boom"));
    expect(await v.c.check()).toEqual({ result: "error", message: "boom" });
  });

  it("returns unavailable when the check fires nothing", async () => {
    expect(await setup().c.check()).toEqual({ result: "unavailable" });
  });

  it("returns available without calling the feed while downloading or ready", async () => {
    const s = setup();
    avail(s);
    expect(await s.c.check()).toEqual({ result: "available", version: "2.0.0" });
    s.ev.emit("update-downloaded", { version: "2.0.0" });
    expect(await s.c.check()).toEqual({ result: "available", version: "2.0.0" });
    expect(s.u.checkForUpdates).not.toHaveBeenCalled();
  });

  it("overlapping checks make one feed call and share the result", async () => {
    const s = setup();
    s.u.checkForUpdates.mockImplementationOnce(async () => {
      await flush();
      s.ev.emit("update-not-available", {});
    });
    const [a, b] = await Promise.all([s.c.check(), s.c.check({ manual: true })]);
    expect(a).toEqual(b);
    expect(a.result).toBe("up-to-date");
    expect(s.u.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it("enabled() null: no feed call, an engine-not-ready error, autoDownload untouched", async () => {
    const s = setup({ auto: null });
    expect(await s.c.check()).toEqual({ result: "error", message: "The engine isn't ready yet." });
    expect(s.u.checkForUpdates).not.toHaveBeenCalled();
    expect(s.u.autoDownload).toBe(true);
    expect(s.published).toEqual([]);
  });
});

describe("UpdateController remembered versions and the startup prompt", () => {
  it("writes pending on update-available (auto on and off) and drops it on update-not-available", () => {
    for (const auto of [true, false]) {
      const s = setup({ auto });
      s.u.autoDownload = auto;
      avail(s);
      expect(s.mem()).toEqual({ pending: "2.0.0" });
      s.ev.emit("update-not-available", {});
      expect(s.mem()).toEqual({});
    }
  });

  it("startup drops a pending or declined that isn't newer, and non-plain versions", () => {
    const a = setup({ current: "2.0.0", memory: { pending: "2.0.0", declined: "1.9.0" } });
    expect(a.mem()).toEqual({});
    const b = setup({ current: "2.0.0", memory: { pending: "2.1.0", declined: "2.1.0" } });
    expect(b.mem()).toEqual({ pending: "2.1.0", declined: "2.1.0" });
    expect(b.writes).toEqual([]);
    const c = setup({ current: "2.0.0-dev", memory: { pending: "2.1.0" } });
    expect(c.mem()).toEqual({});
    const d = setup({ current: "2.0.0", memory: { pending: "2.1.0-rc1" } });
    expect(d.mem()).toEqual({});
  });

  it("asks once, with the version and running steps, when pending was newer at startup", async () => {
    const s = setup({ auto: false, running: 2, memory: { pending: "2.0.0" } });
    avail(s);
    await flush();
    expect(s.d.ask).toHaveBeenCalledTimes(1);
    expect(s.d.ask).toHaveBeenCalledWith("2.0.0", [
      { title: "s0", stage: "build" },
      { title: "s1", stage: "build" },
    ]);
    avail(s);
    await flush();
    expect(s.d.ask).toHaveBeenCalledTimes(1);
  });

  it("doesn't ask without a pending version, or when the version isn't newer than declined", async () => {
    const a = setup({ auto: false });
    avail(a);
    await flush();
    expect(a.d.ask).not.toHaveBeenCalled();
    const b = setup({ auto: false, memory: { pending: "2.0.0", declined: "2.0.0" } });
    avail(b);
    await flush();
    expect(b.d.ask).not.toHaveBeenCalled();
  });

  it("Update now with auto off downloads with installAfter, installs when done, and doesn't confirm", async () => {
    const s = setup({ auto: false, running: 1, memory: { pending: "2.0.0" } });
    s.u.autoDownload = false;
    avail(s);
    await flush();
    expect(s.c.state()).toMatchObject({ phase: "downloading", installAfter: true });
    expect(s.u.downloadUpdate).toHaveBeenCalledTimes(1);
    s.ev.emit("update-downloaded", { version: "2.0.0" });
    expect(s.u.quitAndInstall).toHaveBeenCalledWith(true, true);
    expect(s.d.confirm).not.toHaveBeenCalled();
  });

  it("Update now during a background download keeps the percent and installs when it finishes", async () => {
    let answer!: (v: boolean) => void;
    const s = setup({ memory: { pending: "2.0.0" } });
    s.d.ask.mockImplementationOnce(() => new Promise<boolean>((r) => (answer = r)));
    avail(s);
    s.ev.emit("download-progress", { percent: 40 });
    await flush();
    answer(true);
    await flush();
    expect(s.c.state()).toMatchObject({ phase: "downloading", percent: 40, installAfter: true });
    s.ev.emit("update-downloaded", { version: "2.0.0" });
    expect(s.u.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it("Later sets declined and leaves the state available", async () => {
    const s = setup({ auto: false, ask: false, memory: { pending: "2.0.0" } });
    s.u.autoDownload = false;
    avail(s);
    await flush();
    expect(s.mem()).toEqual({ pending: "2.0.0", declined: "2.0.0" });
    expect(s.c.state()).toEqual({ phase: "available", version: "2.0.0" });
    expect(s.u.downloadUpdate).not.toHaveBeenCalled();
  });

  it("an answer that arrives after installing started does nothing", async () => {
    let answer!: (v: boolean) => void;
    const s = setup({ auto: false, memory: { pending: "2.0.0" } });
    s.u.autoDownload = false;
    s.d.ask.mockImplementationOnce(() => new Promise<boolean>((r) => (answer = r)));
    avail(s);
    await flush();
    s.ev.emit("update-downloaded", { version: "2.0.0" });
    await s.c.install();
    expect(s.c.state().phase).toBe("installing");
    answer(false);
    await flush();
    expect(s.mem().declined).toBeUndefined();
    expect(s.u.quitAndInstall).toHaveBeenCalledTimes(1);
  });
});

describe("UpdateController backups", () => {
  const ready = (s: ReturnType<typeof setup>) => {
    avail(s);
    s.ev.emit("update-downloaded", { version: "2.0.0" });
  };

  it("Update Now backs up once, before beforeInstall and quitAndInstall", async () => {
    const s = setup();
    ready(s);
    await s.c.install();
    expect(s.order).toEqual(["backup", "beforeInstall", "quitAndInstall"]);
    expect(s.c.state().phase).toBe("installing");
  });

  it("tryInstall while idle backs up first", async () => {
    const s = setup();
    ready(s);
    await s.c.tryInstall();
    expect(s.order).toEqual(["backup", "beforeInstall", "quitAndInstall"]);
  });

  it("the startup prompt's Update now backs up first", async () => {
    const s = setup({ memory: { pending: "2.0.0" }, auto: false });
    await s.c.check();
    avail(s);
    s.ev.emit("update-downloaded", { version: "2.0.0" });
    await flush();
    await flush();
    expect(s.order[0]).toBe("backup");
    expect(s.d.backup).toHaveBeenCalledTimes(1);
  });

  it("a backup failure is logged and the install goes ahead", async () => {
    const s = setup({
      backup: () => {
        throw new Error("disk full\nmore");
      },
    });
    ready(s);
    await s.c.install();
    expect(s.d.log).toHaveBeenCalledWith("update backup failed: disk full");
    expect(s.u.quitAndInstall).toHaveBeenCalledTimes(1);
    expect(s.c.state().phase).toBe("installing");
  });

  it("beforeQuit on ready backs up once; again does nothing; after start does nothing", async () => {
    const s = setup();
    ready(s);
    await s.c.beforeQuit();
    await s.c.beforeQuit();
    expect(s.d.backup).toHaveBeenCalledTimes(1);
    const t = setup();
    ready(t);
    await t.c.install();
    t.c.beforeQuit();
    expect(t.d.backup).toHaveBeenCalledTimes(1);
  });

  it("beforeQuit does nothing on none, available and downloading", async () => {
    const s = setup();
    s.c.beforeQuit();
    avail(s);
    s.c.beforeQuit();
    const t = setup({ auto: false });
    await t.c.check();
    avail(t);
    expect(t.c.state().phase).toBe("available");
    t.c.beforeQuit();
    expect(s.d.backup).not.toHaveBeenCalled();
    expect(t.d.backup).not.toHaveBeenCalled();
  });

  it("beforeQuit backs up on error with downloaded", async () => {
    const s = setup();
    ready(s);
    s.u.quitAndInstall.mockImplementation(() => {
      throw new Error("x");
    });
    s.d.backup.mockImplementation(() => {
      throw new Error("no");
    });
    await s.c.install();
    expect(s.c.state()).toMatchObject({ phase: "error", downloaded: true });
    s.d.backup.mockImplementation(() => "/b/y.db");
    s.c.beforeQuit();
    expect(s.d.backup).toHaveBeenCalledTimes(2);
  });

  it("after a failed backup, beforeQuit tries again", async () => {
    const s = setup();
    ready(s);
    s.d.backup.mockImplementationOnce(() => {
      throw new Error("no");
    });
    await s.c.beforeQuit();
    await s.c.beforeQuit();
    expect(s.d.backup).toHaveBeenCalledTimes(2);
    await s.c.beforeQuit();
    expect(s.d.backup).toHaveBeenCalledTimes(2);
  });

  it("with Update automatically off, a downloaded update doesn't install on quit; with it on it does", async () => {
    let auto = true;
    const s = setup({ enabled: async () => auto });
    ready(s);
    auto = false;
    await s.c.beforeQuit();
    expect(s.u.autoInstallOnAppQuit).toBe(false);
    expect(s.d.backup).not.toHaveBeenCalled();
    auto = true;
    await s.c.beforeQuit();
    expect(s.u.autoInstallOnAppQuit).toBe(true);
    expect(s.d.backup).toHaveBeenCalledTimes(1);
  });

  it("doesn't install on quit when the engine can't say, or hasn't yet said, that Update automatically is on", async () => {
    let answer: Promise<boolean | null> = Promise.resolve(true);
    const s = setup({ enabled: () => answer as Promise<boolean> });
    ready(s);
    answer = Promise.resolve(null);
    await s.c.beforeQuit();
    expect(s.u.autoInstallOnAppQuit).toBe(false);
    s.u.autoInstallOnAppQuit = true;
    answer = new Promise(() => {});
    void s.c.beforeQuit();
    expect(s.u.autoInstallOnAppQuit).toBe(false);
    expect(s.d.backup).not.toHaveBeenCalled();
  });

  it("stops the engine before the installer starts", async () => {
    const order: string[] = [];
    const s = setup({ stopEngine: async () => void order.push("stopped") });
    s.u.quitAndInstall.mockImplementation(() => void order.push("install"));
    ready(s);
    await s.c.install();
    await flush();
    expect(order).toEqual(["stopped", "install"]);
  });
});

describe("UpdateController updateNow (Settings → About)", () => {
  it("up to date: returns the check result and installs nothing", async () => {
    const s = setup();
    s.u.checkForUpdates.mockImplementationOnce(async () => void s.ev.emit("update-not-available", {}));
    expect(await s.c.updateNow()).toEqual({ result: "up-to-date", current: "1.0.0" });
    expect(s.u.downloadUpdate).not.toHaveBeenCalled();
    expect(s.u.quitAndInstall).not.toHaveBeenCalled();
  });

  it("a newer version with auto off downloads and installs without asking when nothing runs", async () => {
    const s = setup({ auto: false });
    s.u.checkForUpdates.mockImplementationOnce(async () => void avail(s));
    expect(await s.c.updateNow()).toEqual({ result: "updating", version: "2.0.0" });
    expect(s.d.confirm).not.toHaveBeenCalled();
    expect(s.u.downloadUpdate).toHaveBeenCalled();
    s.ev.emit("update-downloaded", { version: "2.0.0" });
    expect(s.u.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it("already downloaded: installs at once", async () => {
    const s = setup();
    avail(s);
    s.ev.emit("update-downloaded", { version: "2.0.0" });
    expect(await s.c.updateNow()).toEqual({ result: "updating", version: "2.0.0" });
    expect(s.u.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it("steps running and the confirm declined: cancelled, nothing installs", async () => {
    const s = setup({ auto: false, running: 1, confirm: false });
    s.u.checkForUpdates.mockImplementationOnce(async () => void avail(s));
    expect(await s.c.updateNow()).toEqual({ result: "cancelled", version: "2.0.0" });
    expect(s.d.confirm).toHaveBeenCalled();
    expect(s.c.state()).toEqual({ phase: "available", version: "2.0.0" });
  });

  it("a failed check returns the error", async () => {
    const s = setup();
    s.u.checkForUpdates.mockImplementationOnce(async () => void s.ev.emit("error", new Error("offline")));
    expect(await s.c.updateNow()).toEqual({ result: "error", message: "offline" });
  });
});
