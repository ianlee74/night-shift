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
  /** What the window holds that isn't saved, as it names it: closing and updating ask about it first. */
  unsaved: (labels: string[]) => ipcRenderer.invoke("ns:unsaved", labels),
  /** Updates: "state" asks where the update stands (title bar), "install" updates now, "check" checks the feed now (Settings),
   *  "update-now" checks and, when a newer version is found, installs it (Settings → About). */
  update: (op: "state" | "install" | "check" | "update-now") => ipcRenderer.invoke("ns:update", op),
  platform: process.platform,
});
