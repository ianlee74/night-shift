import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attachProblem } from "../src/host/assistant.js";
import { DesktopBridge, desktopCommands } from "../src/host/desktop.js";
import type { HostMessage } from "../src/shared/protocol.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-desk-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function setup(reply: { ok: boolean; error?: string } = { ok: true }) {
  const posted: HostMessage[] = [];
  const execs: string[][] = [];
  const bridge: DesktopBridge = new DesktopBridge((m) => {
    posted.push(m);
    if (m.type === "desktop") queueMicrotask(() => bridge.reply({ type: "desktopReply", id: m.id, ok: reply.ok, result: {}, error: reply.error }));
  });
  const table = desktopCommands({
    desktop: bridge,
    notifier: {} as never,
    store: {} as never,
    workDirs: () => [dir],
    filesDeps: { platform: "win32", execFile: (f, a) => void execs.push([f, ...a]) },
  });
  return { posted, execs, table };
}
const run = (t: ReturnType<typeof setup>, p: string) => t.table["work.open-path"]!.run({ id: 1, path: p }, {} as never) as Promise<{ path: string; opened: string }>;

describe("/report screenshots", () => {
  const ui = { origin: "ui" } as never;
  it("desktop.capture forwards window.capture and returns its result", async () => {
    const posted: HostMessage[] = [];
    const bridge: DesktopBridge = new DesktopBridge((m) => {
      posted.push(m);
      if (m.type === "desktop") queueMicrotask(() => bridge.reply({ type: "desktopReply", id: m.id, ok: true, result: { shot: "2026-01-01-abcd1234.png", width: 10, height: 5 } }));
    });
    const table = desktopCommands({ desktop: bridge, notifier: {} as never, store: {} as never, workDirs: () => [], home: dir });
    const rect = { x: 0, y: 0, width: 10, height: 5 };
    expect(await table["desktop.capture"]!.run({ rect }, ui)).toEqual({ shot: "2026-01-01-abcd1234.png", width: 10, height: 5 });
    expect(posted).toEqual([{ type: "desktop", id: 1, op: "window.capture", args: { rect } }]);
    await expect(table["desktop.capture"]!.run({}, { origin: "cli" } as never)).rejects.toThrow(/only taken from the app/);
  });
  it("rejects bad screenshot names", async () => {
    const t = setup();
    for (const cmd of ["desktop.copy-shot", "desktop.reveal-shot"]) {
      for (const shot of ["../x.png", "a/b.png", "a.b.png", "x"]) await expect(t.table[cmd]!.run({ shot }, ui)).rejects.toThrow(/screenshot's file name/);
    }
  });
});

describe("work.open-path", () => {
  it("opens a document with its app", async () => {
    fs.writeFileSync(path.join(dir, "r.html"), "x");
    const t = setup();
    const r = await run(t, "r.html");
    expect(r.opened).toBe("app");
    expect(t.posted).toEqual([{ type: "desktop", id: 1, op: "open.path", args: { path: path.join(dir, "r.html") } }]);
  });
  it("opens a folder", async () => {
    fs.mkdirSync(path.join(dir, "sub"));
    expect((await run(setup(), "sub")).opened).toBe("folder");
  });
  it("only shows a program", async () => {
    fs.writeFileSync(path.join(dir, "go.cmd"), "x");
    const t = setup();
    expect((await run(t, "go.cmd")).opened).toBe("shown");
    expect(t.posted).toEqual([]);
    expect(t.execs).toEqual([["explorer.exe", `/select,${path.join(dir, "go.cmd")}`]]);
  });
  it("passes on errors", async () => {
    fs.writeFileSync(path.join(dir, "r.html"), "x");
    await expect(run(setup({ ok: false, error: "no app" }), "r.html")).rejects.toThrow("no app");
    await expect(run(setup(), "missing.html")).rejects.toThrow(/Not found/);
  });
  it("can't be attached to an AI", () => {
    expect(attachProblem(setup().table, "work.open-path")).toMatch(/changes things/);
  });
});
