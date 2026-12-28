import path from "node:path";
import type { Store } from "../core/store.js";
import { files } from "../shared/home.js";
import { validShot } from "../shared/report.js";
import { CommandFailure } from "./commands.js";
import type { DesktopOp, HostMessage, HostRequest } from "../shared/protocol.js";
import type { CommandTable } from "./commands.js";
import { openTarget, revealPath, type FilesDeps } from "./files.js";
import type { Notifier } from "./notifier.js";

/** Asks main for things only it can do. */
export class DesktopBridge {
  private next = 1;
  private waiting = new Map<number, { ok(v: unknown): void; fail(e: Error): void }>();
  constructor(private readonly post: (m: HostMessage) => void) {}

  ask<T>(op: DesktopOp, args?: unknown): Promise<T> {
    const id = this.next++;
    return new Promise<T>((ok, fail) => {
      this.waiting.set(id, { ok: ok as (v: unknown) => void, fail });
      this.post({ type: "desktop", id, op, args });
      setTimeout(() => {
        if (this.waiting.delete(id)) fail(new Error("The app didn't answer"));
      }, 10_000).unref?.();
    });
  }

  reply(m: Extract<HostRequest, { type: "desktopReply" }>) {
    const w = this.waiting.get(m.id);
    this.waiting.delete(m.id);
    if (!w) return;
    if (m.ok) w.ok(m.result);
    else w.fail(new Error(m.error ?? "failed"));
  }
}

/** Desktop commands: start at logon, opening a path with its app, notifications, and what's running (for the quit confirm). */
export function desktopCommands(d: { desktop: DesktopBridge; notifier: Notifier; store: Store; workDirs: (id: number) => string[]; running: () => { workId: number; stage: string; worker: string; title: string }[]; filesDeps?: FilesDeps; home?: string }): CommandTable {
  const shotFile = (v: unknown): string => {
    if (!validShot(v)) throw new CommandFailure("bad_args", "shot is a screenshot's file name, like 2026-01-01-ab12cd34.png.");
    return path.join(files.reports(d.home ?? ""), v);
  };
  return {
    "desktop.capture": {
      access: "write",
      summary: 'Takes a screenshot of the app window (or {"rect": {x, y, width, height}} of it) and keeps it in the reports folder; used by /report. Only from the app.',
      run: async (a: { rect?: unknown }, ctx) => {
        if (ctx?.origin !== "ui") throw new CommandFailure("refused", "Screenshots are only taken from the app.");
        try {
          return await d.desktop.ask<{ shot: string; width: number; height: number }>("window.capture", a?.rect && typeof a.rect === "object" ? { rect: a.rect } : {});
        } catch (e) {
          throw new CommandFailure("not_available", (e as Error).message);
        }
      },
    },
    "desktop.copy-shot": {
      access: "write",
      summary: 'Puts a /report screenshot on the clipboard: {"shot": "2026-01-01-ab12cd34.png"}.',
      run: async (a: { shot?: unknown }) => {
        shotFile(a?.shot);
        return d.desktop.ask("clipboard.image", { shot: a.shot });
      },
    },
    "desktop.reveal-shot": {
      access: "write",
      summary: 'Shows a /report screenshot in the file manager: {"shot": "2026-01-01-ab12cd34.png"}.',
      run: async (a: { shot?: unknown }) => revealPath([], shotFile(a?.shot), d.filesDeps),
    },
    "work.open-path": {
      access: "write",
      summary: 'Opens a path from an item\'s text: folders and document types with their default app, anything else shown in the file manager: {"id": 1, "path": "report.html"}.',
      run: async (a: { id?: number; path?: string }) => {
        const t = openTarget(d.workDirs(a?.id ?? 0), String(a?.path ?? ""));
        if (t.kind === "shown") {
          revealPath([], t.path, d.filesDeps);
          return { path: t.path, opened: "shown" };
        }
        await d.desktop.ask("open.path", { path: t.path });
        return { path: t.path, opened: t.kind };
      },
    },
    "desktop.login-item": {
      access: "read",
      summary: "Whether Night Shift starts when you sign in to Windows.",
      run: () => d.desktop.ask("login.get"),
    },
    "desktop.set-login-item": {
      access: "write",
      summary: 'Turns start at logon on or off: {"on": true}. It starts minimized.',
      run: (a: { on?: boolean }) => d.desktop.ask("login.set", { on: !!a?.on }),
    },
    "notify.settings": {
      access: "read",
      summary: "Desktop notification settings: on or off, and quiet hours.",
      run: () => d.notifier.settings(),
    },
    "notify.set": {
      access: "write",
      summary: 'Changes notification settings, e.g. {"enabled": true, "flash": true, "quiet": {"from": "22:00", "to": "07:00"}} (quiet null clears).',
      run: (a: { enabled?: boolean; quiet?: { from: string; to: string } | null; flash?: boolean }) => d.notifier.setSettings(a ?? {}),
    },
    "update.settings": {
      access: "read",
      summary: "Whether the installed app updates itself in the background (downloads, installs when nothing is running). Off by default. Off still checks; the title bar's Update Now installs.",
      run: () => ({ auto: d.store.setting("update.auto", false) }),
    },
    "update.set": {
      access: "write",
      summary: `Turns background updates on or off: {"auto": false}. Off still checks; the title bar's Update Now installs.`,
      run: (a: { auto?: boolean }) => {
        d.store.setSetting("update.auto", a?.auto === true);
        return { auto: d.store.setting("update.auto", false) };
      },
    },
    "engine.running": {
      access: "read",
      summary: "Steps running right now, with each item's title and the step's name (stage) and id (worker): what quitting would interrupt. They carry on at the next start.",
      run: () => d.running(),
    },
  };
}
