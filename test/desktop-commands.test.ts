import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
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
    running: () => [],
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
    const table = desktopCommands({ desktop: bridge, notifier: {} as never, store: {} as never, workDirs: () => [], running: () => [], home: dir });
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

describe("engine.running", () => {
  it("lists a running step by its name, and leaves out ready, paused and waiting ones", async () => {
    const db = new DatabaseSync(path.join(dir, "t.db"));
    const engine = new Engine({ db, home: dir, registry: new Registry(), secrets: new MemorySecrets() });
    try {
      engine.store.putConfig("pipeline", { id: "p", name: "P", running: false, triggers: [], steps: [{ id: "b", name: "Build", kind: "build", mode: "agent", prompt: "x" }], edges: [] } as never);
      const version = engine.runs.versionOf(engine.store.getConfig("pipeline", "p")!);
      const item = (title: string, status: "running" | "ready" | "paused" | "needs_you") => {
        const id = engine.runs.createItem({ pipeline: "p", version, trigger: "in", connector: "", ref: title, title, fields: {}, first: [{ step: "b", via: "" }] });
        engine.runs.setBranch(engine.runs.branches(id)[0]!.id, { status, ...(status === "ready" ? { not_before: Date.now() + 60_000 } : {}) });
        return id;
      };
      const id = item("one", "running");
      item("two", "ready");
      item("three", "paused");
      item("four", "needs_you");
      const table = desktopCommands({ desktop: {} as never, notifier: {} as never, store: engine.store, workDirs: () => [], running: () => engine.runningSteps() });
      expect(await table["engine.running"]!.run({}, {} as never)).toEqual([{ workId: id, stage: "Build", worker: "b", title: "one" }]);
    } finally {
      await engine.shutdown(0);
      db.close();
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

describe("update.settings", () => {
  it("Update automatically is off until it's turned on", async () => {
    const saved = new Map<string, unknown>();
    const store = { setting: (k: string, d: unknown) => saved.get(k) ?? d, setSetting: (k: string, v: unknown) => void saved.set(k, v) };
    const table = desktopCommands({ desktop: new DesktopBridge(() => {}), notifier: {} as never, store: store as never, workDirs: () => [], running: () => [] });
    const call = (cmd: string, a: unknown = {}) => table[cmd]!.run(a as never, {} as never);
    expect(await call("update.settings")).toEqual({ auto: false });
    expect(await call("update.set", {})).toEqual({ auto: false });
    expect(await call("update.set", { auto: true })).toEqual({ auto: true });
    expect(await call("update.settings")).toEqual({ auto: true });
    expect(await call("update.set", { auto: false })).toEqual({ auto: false });
  });
});
