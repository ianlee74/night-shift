import fs from "node:fs";
import type net from "node:net";
import { Engine } from "../core/engine.js";
import { Registry } from "../core/modules.js";
import { files, pipeName } from "../shared/home.js";
import type { AppStatus, HostMessage, HostRequest } from "../shared/protocol.js";
import { coreCommands, dispatch, type CommandTable } from "./commands.js";
import { engineCommands } from "./engine-commands.js";
import { startPipeServer } from "./pipe.js";
import { HostSecrets } from "./secrets.js";
import { openStorage } from "./storage.js";
import { ensureToken } from "./token.js";

/**
 * The engine host, run by main as an Electron utilityProcess. It owns storage, the module registry,
 * the scheduler, the command table and the CLI pipe. It never sees the window, and main never runs
 * engine code. Secrets stay in main; the host asks for them by name.
 */

const home = process.env.NIGHT_SHIFT_HOME!;
const dev = process.env.NIGHT_SHIFT_DEV === "1";
const version = process.env.NIGHT_SHIFT_VERSION ?? "0.0.0";
const port = process.parentPort;
const TICK_MS = 2000;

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
  if (!storage.db) throw new Error(`storage unavailable: ${storage.info.driver === "none" ? storage.info.error : ""}`);

  const secrets = new HostSecrets(post);
  const publish = (topic: string, data: unknown) => post({ type: "topic", topic, data });
  const registry = new Registry();
  const engine = new Engine({ db: storage.db, home, registry, secrets, log, publish });
  const modulesDir = files.modules(home);
  const reloadModules = () => registry.loadFolder(modulesDir, (n, h) => engine.store.trusted(n, h), log);
  await reloadModules();
  engine.recover();

  const status = (): AppStatus => ({
    version,
    home,
    pid: process.pid,
    startedAt: startedAt.toISOString(),
    uptimeSec: Math.round((Date.now() - startedAt.getTime()) / 1000),
    node: process.versions.node,
    electron: process.versions.electron ?? null,
    paused: engine.paused,
    storage: storage.info,
  });
  const table: CommandTable = {
    ...coreCommands({
      status,
      setPaused: (p) => engine.setPaused(p),
      requestQuit: () => post({ type: "quit" }),
      publish,
      table: () => table,
    }),
    ...engineCommands({ engine, modulesDir, reloadModules }),
  };

  port.on("message", async (e: { data: HostRequest }) => {
    const m = e.data;
    if (m.type === "call") post({ type: "reply", id: m.id, ...(await dispatch(table, m.cmd, m.args, { origin: m.origin })) });
    else if (m.type === "secretReply") secrets.reply(m);
    else if (m.type === "shutdown") void shutdown();
  });

  const pipe = pipeName(home, dev);
  let server: net.Server | null = null;
  try {
    server = await startPipeServer(pipe, ensureToken(files.token(home)), () => table);
  } catch (e) {
    log(`pipe failed: ${(e as Error).message}`);
  }

  const tick = setInterval(() => {
    try {
      engine.tick();
    } catch (e) {
      log(`tick: ${(e as Error).stack}`);
    }
  }, TICK_MS);
  // A small heartbeat so the UI can show the engine is alive.
  const beat = setInterval(() => publish("app.heartbeat", { at: new Date().toISOString(), uptimeSec: status().uptimeSec }), 5000);

  async function shutdown() {
    clearInterval(tick);
    clearInterval(beat);
    server?.close();
    // Running steps are abandoned; their leases make them re-run (or fail safely) on the next start.
    await engine.gateway.closeAll().catch(() => {});
    storage.db?.close();
    process.exit(0);
  }

  post({ type: "ready", pipe });
}

main().catch((e) => {
  log(`host failed: ${(e as Error).stack ?? e}`);
  process.exit(1);
});
