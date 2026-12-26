import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Notification, screen, session, shell, utilityProcess, type UtilityProcess } from "electron";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { files } from "../shared/home.js";
import { HostRestarts } from "./host-restarts.js";
import { isRemotePath, opensInApp } from "../shared/links.js";
import type { CallResult, HostMessage, HostRequest } from "../shared/protocol.js";
import { Attention } from "./attention.js";
import { moveHome } from "./home-move.js";
import { parseMode } from "./mode.js";
import { SecretFile } from "./secrets.js";
import { startUpdater } from "./updater.js";
import { writeUpdateBackup } from "./update-backup.js";
import type { UpdateController } from "./update-state.js";
import { loadWindowState, saveWindowState, type WindowState } from "./window-state.js";

/**
 * Main process: the window, the single-instance lock, quitting, and secrets via safeStorage
 * (src/main/secrets.ts). All engine work runs in the host utilityProcess; main only relays.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const dev = !app.isPackaged;
const envHome = process.env.NIGHT_SHIFT_HOME;

// A home set by NIGHT_SHIFT_HOME (tests, side-by-side setups) gets its own Electron profile, and
// with it its own single-instance lock, so it runs alongside the normal app.
if (envHome) app.setPath("userData", path.join(envHome, "electron"));

// The lock comes first: a second launch just focuses the running window.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// With the lock held nobody else of this build uses the home, so it can be moved to its current
// name (night-shift-2 -> night-shift). A home set by NIGHT_SHIFT_HOME is never moved.
const home = envHome || moveHome(dev).home;

let win: BrowserWindow | null = null;
let host: UtilityProcess | null = null;
let quitting = false;
let nextId = 1;
const pending = new Map<number, (r: CallResult) => void>();
const secrets = new SecretFile(files.secrets(home), (m) => console.error(`[secrets] ${m}`));
/** Started by the login item: open minimized. */
const { headless, hidden } = parseMode(process.argv);
/** The session focus (`ns run --only`), kept here so a restarted host gets it back. Ends when Main quits. */
let focus: string[] | null = null;
/** Set once the owner has agreed to quit (or nothing was running). */
let closeConfirmed = false;
/** What the window holds that isn't saved, as it names it. */
let unsaved: string[] = [];
const notices = new Set<Notification>();
const attention = new Attention((on) => win?.flashFrame(on), () => !!win?.isFocused());

/** The login item carries --hidden so a start at logon opens minimized. */
const LOGIN_ARGS = ["--hidden"];

async function desktopRequest(m: Extract<HostMessage, { type: "desktop" }>): Promise<HostRequest> {
  try {
    if (m.op === "open.path") {
      // Checked again here: a folder, or a document type that exists. Never a program.
      const p = (m.args as { path?: unknown } | undefined)?.path;
      if (typeof p !== "string" || !p || !path.isAbsolute(p) || isRemotePath(p)) throw new Error("Not an absolute path");
      const st = fs.statSync(p);
      if (!st.isDirectory() && !(st.isFile() && opensInApp(p))) throw new Error("That type isn't opened from here");
      const err = await shell.openPath(p);
      if (err) throw new Error(err);
      return { type: "desktopReply", id: m.id, ok: true, result: { path: p } };
    }
    if (m.op === "login.get") {
      if (dev) return { type: "desktopReply", id: m.id, ok: true, result: { on: false, available: false, why: "Only the installed app can start at logon." } };
      const s = app.getLoginItemSettings({ args: LOGIN_ARGS });
      return { type: "desktopReply", id: m.id, ok: true, result: { on: s.openAtLogin, available: true } };
    }
    if (m.op === "login.set") {
      if (dev) throw new Error("Only the installed app can start at logon.");
      const on = !!(m.args as { on?: boolean } | undefined)?.on;
      app.setLoginItemSettings({ openAtLogin: on, args: LOGIN_ARGS });
      return { type: "desktopReply", id: m.id, ok: true, result: { on } };
    }
    if (m.op === "window.capture") {
      if (!win || win.isDestroyed()) throw new Error("No window is open.");
      if (win.isMinimized() || !win.isVisible()) throw new Error("The window is minimized or hidden.");
      const [cw = 1, ch = 1] = win.getContentSize();
      const r = (m.args as { rect?: { x?: number; y?: number; width?: number; height?: number } } | undefined)?.rect;
      const x = Math.max(0, Math.min(cw - 1, Math.round(Number(r?.x ?? 0))));
      const y = Math.max(0, Math.min(ch - 1, Math.round(Number(r?.y ?? 0))));
      const rect = { x, y, width: Math.max(1, Math.min(cw - x, Math.round(Number(r?.width ?? cw)))), height: Math.max(1, Math.min(ch - y, Math.round(Number(r?.height ?? ch)))) };
      const img = await win.webContents.capturePage(rect);
      const dir = files.reports(home);
      fs.mkdirSync(dir, { recursive: true });
      const shot = `${new Date().toISOString().slice(0, 10)}-${randomBytes(4).toString("hex")}.png`;
      fs.writeFileSync(path.join(dir, shot), img.toPNG());
      const size = img.getSize();
      fs.writeFileSync(path.join(dir, shot.replace(/\.png$/, ".thumb.png")), (size.width > 480 ? img.resize({ width: 480 }) : img).toPNG());
      // Screenshots older than 30 days are deleted.
      const old = Date.now() - 30 * 24 * 3600_000;
      for (const f of fs.readdirSync(dir)) {
        try {
          const fp = path.join(dir, f);
          if (/\.png$/.test(f) && fs.statSync(fp).mtimeMs < old) fs.rmSync(fp);
        } catch {
          /* leave it */
        }
      }
      return { type: "desktopReply", id: m.id, ok: true, result: { shot, width: size.width, height: size.height } };
    }
    if (m.op === "clipboard.image") {
      const shot = (m.args as { shot?: unknown } | undefined)?.shot;
      if (typeof shot !== "string" || !/^[A-Za-z0-9_-]+\.png$/.test(shot)) throw new Error("Not a screenshot name");
      const file = path.join(files.reports(home), shot);
      if (!fs.existsSync(file)) throw new Error("That screenshot isn't there any more");
      await clipboard.write([new ClipboardItem({ "image/png": new Blob([fs.readFileSync(file)], { type: "image/png" }) })]);
      return { type: "desktopReply", id: m.id, ok: true, result: { shot } };
    }
    throw new Error(`unknown desktop op ${m.op}`);
  } catch (e) {
    return { type: "desktopReply", id: m.id, ok: false, error: (e as Error).message };
  }
}

/** Shows a Windows notification; clicking it brings the window up on the page it names. */
function notify(m: Extract<HostMessage, { type: "notify" }>) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: m.title, body: m.body, silent: false });
  notices.add(n);
  const forget = () => notices.delete(n);
  n.on("click", () => {
    forget();
    showWindow();
    win?.webContents.send("ns:topic", "app.navigate", { page: m.page, ...(m.work ? { work: m.work } : {}) });
  });
  n.on("close", forget);
  n.show();
}

function showWindow() {
  if (!win) createWindow();
  else {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
}

/** Answers the host's secret requests. Values pass only between main and the host; nothing is logged. */
async function secretRequest(m: Extract<HostMessage, { type: "secret" }>): Promise<HostRequest> {
  try {
    switch (m.op) {
      case "get":
        return { type: "secretReply", id: m.id, ok: true, value: await secrets.get(m.name ?? "") };
      case "set":
        await secrets.set(m.name ?? "", m.value ?? "");
        return { type: "secretReply", id: m.id, ok: true };
      case "delete":
        secrets.delete(m.name ?? "");
        return { type: "secretReply", id: m.id, ok: true };
      case "list":
        return { type: "secretReply", id: m.id, ok: true, names: secrets.list() };
    }
  } catch (e) {
    return { type: "secretReply", id: m.id, ok: false, error: (e as Error).message };
  }
}

const restarts = new HostRestarts();
/** Why the engine couldn't start, in its own words. */
let hostProblem: string | null = null;

/** The engine keeps stopping: say why, and let the owner choose. */
async function engineGaveUp() {
  const why = hostProblem ?? "It stops soon after it starts.";
  if (headless) {
    process.stderr.write(`${why}\n`);
    return app.exit(1);
  }
  const opts = {
    type: "error" as const,
    buttons: ["Try again", "Open the logs folder", "Quit"],
    defaultId: 0,
    cancelId: 2,
    title: "Night Shift",
    message: "Night Shift's engine can't start.",
    detail: `${why}\n\nNothing runs until it does. The logs folder has the details (host.log). If the database is damaged, the user guide says how to put a backup back.`,
  };
  const { response } = win && !win.isDestroyed() ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
  if (quitting) return;
  if (response === 2) return app.quit();
  if (response === 1) await shell.openPath(files.logs(home));
  restarts.reset();
  startHost();
}

function startHost() {
  const startedAt = Date.now();
  hostProblem = null;
  host = utilityProcess.fork(path.join(here, "host.js"), [], {
    serviceName: "Night Shift engine",
    stdio: "pipe",
    env: {
      ...process.env,
      NIGHT_SHIFT_HOME: home,
      NIGHT_SHIFT_DEV: dev ? "1" : "0",
      NIGHT_SHIFT_VERSION: app.getVersion(),
      ...(headless ? { NIGHT_SHIFT_HEADLESS: "1" } : {}),
      ...(focus ? { NIGHT_SHIFT_FOCUS: JSON.stringify(focus) } : {}),
    },
  });
  host.stdout?.on("data", (d) => process.stdout.write(`[host] ${d}`));
  host.stderr?.on("data", (d) => process.stderr.write(`[host] ${d}`));
  host.on("message", (m: HostMessage) => {
    if (m.type === "reply") {
      const done = pending.get(m.id);
      pending.delete(m.id);
      done?.(m.ok ? { ok: true, result: m.result } : { ok: false, error: m.error });
    } else if (m.type === "topic") {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send("ns:topic", m.topic, m.data);
    } else if (m.type === "secret") {
      void secretRequest(m).then((r) => host?.postMessage(r));
    } else if (m.type === "desktop") {
      void desktopRequest(m).then((r) => host?.postMessage(r));
    } else if (m.type === "notify") {
      notify(m);
    } else if (m.type === "attention") {
      attention.set(m.count, m.flash);
    } else if (m.type === "focus") {
      focus = m.ids && m.ids.length ? m.ids : null;
    } else if (m.type === "fatal") {
      if (headless) {
        process.stderr.write(`${m.message}\n`);
        quitting = true;
        app.exit(1);
      } else {
        hostProblem = m.message;
        console.error(m.message);
      }
    } else if (m.type === "quit") {
      app.quit();
    } else if (m.type === "ready") {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send("ns:topic", "app.ready", {});
    }
  });
  host.on("exit", (code) => {
    host = null;
    for (const [id, done] of pending) {
      pending.delete(id);
      done({ ok: false, error: { code: "failed", message: "The engine stopped." } });
    }
    if (!quitting) {
      const wait = restarts.next(Date.now() - startedAt);
      console.error(`engine exited (${code}); ${wait === null ? "not restarting" : `restarting in ${wait / 1000}s`}`);
      if (wait === null) void engineGaveUp();
      else setTimeout(() => !quitting && !host && startHost(), wait);
    }
  });
}

function callHost(cmd: string, args: unknown): Promise<CallResult> {
  if (!host) return Promise.resolve({ ok: false, error: { code: "failed", message: "The engine isn't running." } });
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    host!.postMessage({ type: "call", id, cmd, args, origin: "ui" } satisfies HostRequest);
  });
}

/** The page may copy text; nothing else a web page can ask for (camera, location, reading the clipboard) is used. */
function limitPermissions() {
  const allowed = (p: string) => p === "clipboard-sanitized-write";
  session.defaultSession.setPermissionRequestHandler((_w, p, done) => done(allowed(p)));
  session.defaultSession.setPermissionCheckHandler((_w, p) => allowed(p));
}

function createWindow() {
  const state = loadWindowState(files.windowState(home), screen.getAllDisplays().map((d) => d.workArea));
  win = new BrowserWindow({
    ...state,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: "Night Shift",
    // No Windows frame: the page draws its own title bar (logo, name, Assistant toggle and the
    // minimize, maximize and close buttons). "hidden" keeps the resize edges, snapping and shadow.
    titleBarStyle: "hidden",
    // The installed app takes its icon from the exe; a dev run needs it given.
    ...(dev ? { icon: path.join(app.getAppPath(), "build", "icon.png") } : {}),
    backgroundColor: "#111318",
    webPreferences: {
      preload: path.join(here, "../preload/index.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  win.once("ready-to-show", () => {
    if (state.maximized) win?.maximize();
    if (hidden) {
      win?.showInactive();
      win?.minimize();
    } else win?.show();
    attention.windowShown();
  });
  const w = win;
  w.on("focus", () => attention.focused());
  const sendState = () => w.webContents.send("ns:topic", "window.state", windowState(w));
  for (const ev of ["maximize", "unmaximize", "enter-full-screen", "leave-full-screen"] as const) w.on(ev as "maximize", sendState);
  w.on("close", (e) => {
    saveWindowState(files.windowState(home), currentState(w));
    if (closeConfirmed || quitting || headless) return;
    e.preventDefault();
    void confirmClose(w);
  });
  // The renderer never navigates away or opens windows; links go to the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  if (dev && process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(path.join(here, "../renderer/index.html"));
  // A page that's gone or loading again holds nothing; it says so itself once it does.
  win.webContents.on("did-start-loading", () => (unsaved = []));
  win.webContents.on("render-process-gone", () => (unsaved = []));
  win.on("closed", () => {
    win = null;
    unsaved = [];
  });
}

function windowState(w: BrowserWindow) {
  return { maximized: w.isMaximized(), fullScreen: w.isFullScreen() };
}

/** The title bar's own buttons. Close goes through the close handler, so it still asks first. */
function windowControl(w: BrowserWindow, op: unknown) {
  if (op === "minimize") w.minimize();
  else if (op === "maximize") {
    if (w.isMaximized()) w.unmaximize();
    else w.maximize();
  } else if (op === "close") w.close();
  return windowState(w);
}

function currentState(w: BrowserWindow): WindowState {
  const b = w.getNormalBounds();
  return { x: b.x, y: b.y, width: b.width, height: b.height, maximized: w.isMaximized() };
}

async function runningSteps() {
  const r = await callHost("engine.running", {});
  return r.ok && Array.isArray(r.result) ? (r.result as { title: string; stage: string }[]) : [];
}

/** The bullet list of running steps shown in the confirm dialogs: at most six, then "…and N more". */
function runningList(running: { title: string; stage: string }[]) {
  const NL = String.fromCharCode(10);
  const list = running.slice(0, 6).map((x) => `• ${x.title || "(untitled)"} (${x.stage})`).join(NL);
  const more = running.length > 6 ? `${NL}…and ${running.length - 6} more` : "";
  return { list: list + more, NL };
}

let updates: UpdateController | null = null;

/**
 * The main window once it is visible and not minimized (after a sign-in start with --hidden, that
 * is when the user restores it), or null when there is no window.
 */
function windowReady(): Promise<BrowserWindow | null> {
  return new Promise((resolve) => {
    const w = win;
    if (!w || w.isDestroyed()) return resolve(null);
    const ok = () => w.isVisible() && !w.isMinimized();
    if (ok()) return resolve(w);
    const done = () => {
      if (!ok()) return;
      for (const ev of ["restore", "show", "focus"] as const) w.removeListener(ev as "show", done);
      w.removeListener("closed", gone);
      resolve(w);
    };
    const gone = () => resolve(null);
    for (const ev of ["restore", "show", "focus"] as const) w.on(ev as "show", done);
    w.once("closed", gone);
  });
}

/** What closing or restarting would lose or stop, for its dialog: unsaved changes first, then running steps. */
function lossOf(running: { title: string; stage: string }[], stops: string) {
  const NL = "\n";
  const steps = running.length === 1 ? "1 step is running." : `${running.length} steps are running.`;
  const lost = unsaved.length ? `Not saved, and lost if you go on:${NL}${unsaved.slice(0, 6).map((x) => `• ${x}`).join(NL)}${unsaved.length > 6 ? `${NL}…and ${unsaved.length - 6} more` : ""}` : "";
  const work = running.length ? `${stops} An action that may have changed something asks you first.${NL}${NL}${runningList(running).list}` : "";
  return {
    message: [unsaved.length ? "You have unsaved changes." : "", running.length ? steps : ""].filter(Boolean).join(" "),
    detail: [lost, work].filter(Boolean).join(`${NL}${NL}`),
  };
}

/**
 * Close means quit. When steps are running, ask first: they stop now and pick up again on the next
 * start (a resumed session where there is one). An action that may have changed something asks
 * instead of running again.
 */
async function confirmClose(w: BrowserWindow) {
  const running = await runningSteps();
  if (running.length || unsaved.length) {
    const { response } = await dialog.showMessageBox(w, {
      type: "warning",
      buttons: ["Quit", running.length ? "Keep running" : "Cancel"],
      defaultId: 1,
      cancelId: 1,
      title: "Quit Night Shift?",
      ...lossOf(running, "Closing Night Shift stops all work. Running steps pick up again the next time it starts."),
    });
    if (response !== 0) return;
  }
  closeConfirmed = true;
  app.quit();
}

// Windows needs an identity to show notifications: the installed app's id, or this exe in a dev run.
if (process.platform === "win32") app.setAppUserModelId(dev ? process.execPath : "com.ianlee74.night-shift");

// A second `--headless` launch (a slow `ns run` ping, a re-fired scheduled task) never pops a window.
app.on("second-instance", (_e, argv) => {
  if (!parseMode(argv).headless) showWindow();
});

app.whenReady().then(() => {
  ipcMain.handle("ns:window", (e, op: unknown) => {
    if (!win || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) return null;
    return windowControl(win, op);
  });
  ipcMain.handle("ns:unsaved", (e, labels: unknown) => {
    if (!win || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) return;
    unsaved = Array.isArray(labels) ? labels.filter((x) => typeof x === "string").map((x) => x.slice(0, 200)) : [];
  });
  ipcMain.handle("ns:update", (e, op: unknown) => {
    if (!win || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) return null;
    if (op === "state") return updates?.state() ?? { phase: "none" };
    if (op === "install") return updates?.install() ?? { phase: "none" };
    if (op === "check") return updates?.check({ manual: true }) ?? { result: "unavailable" };
    if (op === "update-now") return updates?.updateNow() ?? { result: "unavailable" };
    return null;
  });
  ipcMain.handle("ns:call", (e, cmd: unknown, args: unknown) => {
    // Only our own window's top frame may call in.
    if (!win || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) {
      return { ok: false, error: { code: "unauthorized", message: "Not allowed." } };
    }
    if (typeof cmd !== "string") return { ok: false, error: { code: "bad_request", message: "No command." } };
    return callHost(cmd, args);
  });
  startHost();
  // Headless: no window and no updater (its confirm is a dialog, and an unattended engine must not restart itself).
  if (headless) return;
  limitPermissions();
  createWindow();
  updates = startUpdater({
    idle: async () => !unsaved.length && (await runningSteps()).length === 0,
    unsaved: () => unsaved.length > 0,
    running: runningSteps,
    confirm: async (running) => {
      const opts = {
        type: "warning" as const,
        buttons: ["Update now", "Later"],
        defaultId: 1,
        cancelId: 1,
        title: "Update Night Shift?",
        ...lossOf(running, "Updating restarts Night Shift and stops all work. Running steps pick up again after the restart."),
      };
      const { response } = win && !win.isDestroyed() ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
      return response === 0;
    },
    publish: (s) => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send("ns:topic", "update.state", s);
    },
    backup: () => writeUpdateBackup(home, app.getVersion()),
    beforeInstall: () => {
      closeConfirmed = true;
    },
    // The installer ends the app by force soon after it starts, so the engine stops first.
    stopEngine: stopHost,
    installFailed: () => {
      closeConfirmed = false;
      quitting = false;
      if (!host) startHost();
    },
    enabled: async () => {
      const r = await callHost("update.settings", {});
      if (!r.ok) return null;
      return (r.result as { auto?: boolean })?.auto !== false;
    },
    current: app.getVersion(),
    memory: {
      get: () => {
        try {
          const m = JSON.parse(fs.readFileSync(files.update(home), "utf8")) as { pending?: unknown; declined?: unknown };
          return {
            ...(typeof m.pending === "string" ? { pending: m.pending } : {}),
            ...(typeof m.declined === "string" ? { declined: m.declined } : {}),
          };
        } catch {
          return {};
        }
      },
      set: (m) => {
        try {
          fs.writeFileSync(files.update(home), JSON.stringify(m));
        } catch {
          // never fail over this
        }
      },
    },
    ask: async (version, running) => {
      const w = await windowReady();
      const { list, NL } = runningList(running);
      const steps = running.length ? `${NL}${NL}Running steps stop now and pick up again after the restart. An action that may have changed something asks you first.${NL}${NL}${list}` : "";
      const opts = {
        type: running.length ? ("warning" as const) : ("info" as const),
        buttons: ["Update now", "Later"],
        defaultId: 0,
        cancelId: 1,
        title: "Update Night Shift?",
        message: `Version ${version} is available.`,
        detail: `Night Shift closed last time before this update was installed. Updating restarts Night Shift.${steps}`,
      };
      const { response } = w ? await dialog.showMessageBox(w, opts) : await dialog.showMessageBox(opts);
      return response === 0;
    },
    log: (m) => console.log(`[update] ${m}`),
  });
});

// Close means quit: the engine stops with the window (the close handler asks first when work is running).
// A headless engine has no window to close it: only `ns stop` or the host's quit ends it.
app.on("window-all-closed", () => {
  if (!headless) app.quit();
});

/** The longest the engine gets to stop its steps and close its database. */
const STOP_MS = 4000;

/** Stops the engine and waits until it has: a write that's under way gets its answer recorded, and the database is closed. */
function stopHost(): Promise<void> {
  const h = host;
  quitting = true;
  if (!h) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      h.kill();
      resolve();
    }, STOP_MS);
    h.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    h.postMessage({ type: "shutdown" } satisfies HostRequest);
  });
}

/** Set once everything that must happen before the app ends has. */
let mayQuit = false;
let ending: Promise<void> | null = null;

app.on("before-quit", (e) => {
  if (mayQuit) return;
  // The quit waits: Electron ends the engine with the app, in the middle of whatever it's doing.
  e.preventDefault();
  ending ??= (async () => {
    if (win && !win.isDestroyed()) saveWindowState(files.windowState(home), currentState(win));
    // Asks the engine, so before it stops.
    await Promise.race([updates?.beforeQuit(), new Promise((r) => setTimeout(r, 2000))]).catch(() => {});
    await stopHost();
    mayQuit = true;
    app.quit();
  })();
});
