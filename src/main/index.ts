import { app, BrowserWindow, ipcMain, shell, utilityProcess, type UtilityProcess } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { files, resolveHome } from "../shared/home.js";
import type { CallResult, HostMessage, HostRequest } from "../shared/protocol.js";
import { SecretFile } from "./secrets.js";

/**
 * Main process: the window, the single-instance lock, quitting, and secrets via safeStorage
 * (src/main/secrets.ts). All engine work runs in the host utilityProcess; main only relays.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const dev = !app.isPackaged;
const home = resolveHome(dev);

// A home set by NIGHT_SHIFT_HOME (tests, side-by-side setups) gets its own Electron profile, and
// with it its own single-instance lock, so it runs alongside the normal app.
if (process.env.NIGHT_SHIFT_HOME) app.setPath("userData", path.join(home, "electron"));

// The lock comes first: a second launch just focuses the running window.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let win: BrowserWindow | null = null;
let host: UtilityProcess | null = null;
let quitting = false;
let nextId = 1;
const pending = new Map<number, (r: CallResult) => void>();
const secrets = new SecretFile(files.secrets(home));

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

function startHost() {
  host = utilityProcess.fork(path.join(here, "host.js"), [], {
    serviceName: "Night Shift engine",
    stdio: "pipe",
    env: {
      ...process.env,
      NIGHT_SHIFT_HOME: home,
      NIGHT_SHIFT_DEV: dev ? "1" : "0",
      NIGHT_SHIFT_VERSION: app.getVersion(),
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
      console.error(`engine exited (${code}); restarting`);
      setTimeout(startHost, 1000);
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

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: "Night Shift",
    backgroundColor: "#111318",
    webPreferences: {
      preload: path.join(here, "../preload/index.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  win.once("ready-to-show", () => win?.show());
  // The renderer never navigates away or opens windows; links go to the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  if (dev && process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(path.join(here, "../renderer/index.html"));
  win.on("closed", () => {
    win = null;
  });
}

app.on("second-instance", () => {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(() => {
  ipcMain.handle("ns:call", (e, cmd: unknown, args: unknown) => {
    // Only our own window's top frame may call in.
    if (!win || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) {
      return { ok: false, error: { code: "unauthorized", message: "Not allowed." } };
    }
    if (typeof cmd !== "string") return { ok: false, error: { code: "bad_request", message: "No command." } };
    return callHost(cmd, args);
  });
  startHost();
  createWindow();
});

// Close means quit: the engine stops with the window. (Milestone 9 adds the running-work confirm.)
app.on("window-all-closed", () => app.quit());

app.on("before-quit", () => {
  quitting = true;
  if (host) {
    host.postMessage({ type: "shutdown" } satisfies HostRequest);
    const h = host;
    setTimeout(() => h.kill(), 2000).unref();
  }
});
