import { randomBytes } from "node:crypto";
import fs from "node:fs";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callPipe, NotRunning } from "../src/cli/client.js";
import { coreCommands, dispatch, type CommandTable } from "../src/host/commands.js";
import { startPipeServer, tokensMatch } from "../src/host/pipe.js";
import { openStorage } from "../src/host/storage.js";
import { ensureToken } from "../src/host/token.js";
import { defaultHome, legacyHome, pipeName } from "../src/shared/home.js";
import type { AppStatus } from "../src/shared/protocol.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ns2-test-"));
const pipe = pipeName(tmp, true);
const token = ensureToken(path.join(tmp, "install-token"));
let paused = false;
let quitRequested = false;

const status = (): AppStatus => ({
  version: "test",
  home: tmp,
  pid: process.pid,
  startedAt: new Date().toISOString(),
  uptimeSec: 0,
  node: process.versions.node,
  electron: null,
  paused,
  pausedProjects: [],
  pausedPipelines: [],
  storage: { driver: "node:sqlite", sqlite: "x" },
});
const table: CommandTable = coreCommands({
  status,
  setPaused: (p) => {
    paused = p;
  },
  requestQuit: () => {
    quitRequested = true;
  },
  publish: () => {},
  table: () => table,
});
let server: net.Server;

beforeAll(async () => {
  server = await startPipeServer(pipe, token, () => table);
});
afterAll(() => {
  server.close();
});

describe("pipe server", () => {
  it("answers a command with the right token", async () => {
    const r = await callPipe(pipe, token, "app.status");
    expect(r.ok).toBe(true);
    if (r.ok) expect((r.result as AppStatus).home).toBe(tmp);
  });

  it("rejects a wrong token and runs nothing", async () => {
    const r = await callPipe(pipe, "0".repeat(64), "app.pause");
    expect(r).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(paused).toBe(false);
  });

  it("reports an unknown command", async () => {
    const r = await callPipe(pipe, token, "app.nope");
    expect(r).toMatchObject({ ok: false, error: { code: "unknown_command" } });
  });

  it("does not treat inherited object keys as commands", async () => {
    const r = await callPipe(pipe, token, "toString");
    expect(r).toMatchObject({ ok: false, error: { code: "unknown_command" } });
  });

  it("runs write commands (global pause) through the same table", async () => {
    expect((await callPipe(pipe, token, "app.pause")).ok).toBe(true);
    expect(paused).toBe(true);
    expect((await callPipe(pipe, token, "app.resume")).ok).toBe(true);
    expect(paused).toBe(false);
  });

  it("stop replies before it quits", async () => {
    const r = await callPipe(pipe, token, "app.stop");
    expect(r).toMatchObject({ ok: true, result: { stopping: true } });
    await new Promise((res) => setTimeout(res, 100));
    expect(quitRequested).toBe(true);
  });

  it("says Night Shift isn't running when nothing listens", async () => {
    await expect(callPipe(pipeName(path.join(tmp, "other"), true), token, "app.ping")).rejects.toBeInstanceOf(NotRunning);
  });
});

describe("command table", () => {
  it("UI and CLI calls reach the same commands", async () => {
    const ui = await dispatch(table, "app.ping", {}, { origin: "ui" });
    const cli = await dispatch(table, "app.ping", {}, { origin: "cli" });
    expect(ui.ok && cli.ok).toBe(true);
  });

  it("turns a thrown error into a failed result", async () => {
    const t: CommandTable = { boom: { access: "read", summary: "", run: () => { throw new Error("bad"); } } };
    expect(await dispatch(t, "boom", {}, { origin: "ui" })).toEqual({ ok: false, error: { code: "failed", message: "bad" } });
  });
});

describe("home, pipe name and token", () => {
  it("gives a different pipe to every home and to dev", () => {
    expect(pipeName(tmp, true)).not.toBe(pipeName(path.join(tmp, "b"), true));
    expect(pipeName(defaultHome(false), false)).not.toBe(pipeName(defaultHome(true), true));
  });

  it("gives the old and new default home the same plain pipe, and a temp home a hashed one", () => {
    expect(pipeName(legacyHome(false), false)).toBe(pipeName(defaultHome(false), false));
    expect(pipeName(legacyHome(true), true)).toBe(pipeName(defaultHome(true), true));
    expect(pipeName(tmp, false)).not.toBe(pipeName(defaultHome(false), false));
  });

  it("keeps the same token across restarts", () => {
    expect(ensureToken(path.join(tmp, "install-token"))).toBe(token);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
  });

  it("compares tokens safely", () => {
    expect(tokensMatch(token, token)).toBe(true);
    expect(tokensMatch(randomBytes(32).toString("hex"), token)).toBe(false);
    expect(tokensMatch("short", token)).toBe(false);
    expect(tokensMatch(undefined, token)).toBe(false);
  });
});

describe("storage", () => {
  it("opens with node:sqlite", async () => {
    const s = await openStorage(path.join(tmp, "t.db"));
    expect(s.info.driver).toBe("node:sqlite");
    s.db?.close();
  });
});
