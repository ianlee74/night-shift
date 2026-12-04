import fs from "node:fs";
import type net from "node:net";
import { files, pipeName } from "../shared/home.js";
import type { AppStatus, HostMessage, HostRequest } from "../shared/protocol.js";
import { coreCommands, dispatch, type CommandTable } from "./commands.js";
import { startPipeServer } from "./pipe.js";
import { openStorage } from "./storage.js";
import { ensureToken } from "./token.js";

/**
 * The engine host, run by main as an Electron utilityProcess. It owns storage, the command table
 * and the CLI pipe (and, from milestone 2, the scheduler, modules and connectors). It never sees
 * the window, and main never runs engine code.
 */

const home = process.env.NIGHT_SHIFT_HOME!;
const dev = process.env.NIGHT_SHIFT_DEV === "1";
const version = process.env.NIGHT_SHIFT_VERSION ?? "0.0.0";
const port = process.parentPort;

function post(m: HostMessage) {
  port.postMessage(m);
}

function log(msg: string) {
  try {
    fs.mkdirSync(files.logs(home), { recursive: true });
    fs.appendFileSync(`${files.logs(home)}/host.log`, `${new Date().toISOString()} ${msg}\n`);
  } catch {}
}

async function main() {
  fs.mkdirSync(home, { recursive: true });
  const startedAt = new Date();
  const storage = await openStorage(files.database(home));
  log(`host started: node ${process.versions.node}, storage ${JSON.stringify(storage.info)}`);
  let paused = false;

  const status = (): AppStatus => ({
    version,
    home,
    pid: process.pid,
    startedAt: startedAt.toISOString(),
    uptimeSec: Math.round((Date.now() - startedAt.getTime()) / 1000),
    node: process.versions.node,
    electron: process.versions.electron ?? null,
    paused,
    storage: storage.info,
  });
  const publish = (topic: string, data: unknown) => post({ type: "topic", topic, data });
  const table: CommandTable = coreCommands({
    status,
    setPaused: (p) => {
      paused = p;
    },
    requestQuit: () => post({ type: "quit" }),
    publish,
  });

  port.on("message", async (e: { data: HostRequest }) => {
    const m = e.data;
    if (m.type === "call") post({ type: "reply", id: m.id, ...(await dispatch(table, m.cmd, m.args, { origin: m.origin })) });
    else if (m.type === "shutdown") shutdown();
  });

  const pipe = pipeName(home, dev);
  let server: net.Server | null = null;
  try {
    server = await startPipeServer(pipe, ensureToken(files.token(home)), () => table);
  } catch (e) {
    log(`pipe failed: ${(e as Error).message}`);
  }

  // A small heartbeat so the UI can show the engine is alive; later topics carry real changes.
  const beat = setInterval(() => publish("app.heartbeat", { at: new Date().toISOString(), uptimeSec: status().uptimeSec }), 5000);

  function shutdown() {
    clearInterval(beat);
    server?.close();
    storage.db?.close();
    process.exit(0);
  }

  post({ type: "ready", pipe });
}

main().catch((e) => {
  log(`host failed: ${(e as Error).stack ?? e}`);
  process.exit(1);
});
