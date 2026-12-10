import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

/**
 * The renderer's only door: `window.nightShift.call(cmd, args)` and `.on(topic, fn)`. Built as
 * CommonJS because sandboxed preloads can't be ES modules.
 */
contextBridge.exposeInMainWorld("nightShift", {
  call: (cmd: string, args?: unknown) => ipcRenderer.invoke("ns:call", cmd, args),
  on: (topic: string, fn: (data: unknown) => void) => {
    const listener = (_e: IpcRendererEvent, t: string, data: unknown) => {
      if (t === topic || topic === "*") fn(topic === "*" ? { topic: t, data } : data);
    };
    ipcRenderer.on("ns:topic", listener);
    return () => {
      ipcRenderer.removeListener("ns:topic", listener);
    };
  },
  /** The title bar's buttons: "minimize", "maximize" (toggles), "close", or "state" to ask. */
  window: (op: "minimize" | "maximize" | "close" | "state") => ipcRenderer.invoke("ns:window", op),
  /** The title bar's Update Now: "state" asks where the update stands, "install" updates now. */
  update: (op: "state" | "install") => ipcRenderer.invoke("ns:update", op),
  platform: process.platform,
});
