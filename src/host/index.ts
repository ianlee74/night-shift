import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUILTINS } from "../builtin/index.js";
import type net from "node:net";
import { Engine } from "../core/engine.js";
import { Registry } from "../core/modules.js";
import { files, newPipeName } from "../shared/home.js";
import type { AppStatus, HostMessage, HostRequest } from "../shared/protocol.js";
import { coreCommands, dispatch, type CommandTable } from "./commands.js";
import { Designer, designCommands } from "./designer.js";
import { DesktopBridge, desktopCommands } from "./desktop.js";
import { engineCommands } from "./engine-commands.js";
import { assistantCommands } from "./assistant.js";
import { scriptCommands } from "./script-gen.js";
import { StepDescriber, describeCommands } from "./step-describe.js";
import { workCommands } from "./work-commands.js";
import { Notifier } from "./notifier.js";
import { startPipeServer } from "./pipe.js";
import { maskOldLogs } from "../core/old-logs.js";
import { HostSecrets } from "./secrets.js";
import { openStorage } from "./storage.js";
import { ensureToken, ownerOnly } from "./token.js";

/**
 * The engine host, run by main as an Electron utilityProcess. It owns storage, the module registry,
 * the scheduler, the command table and the CLI pipe. It never sees the window, and main never runs
 * engine code. Secrets stay in main; the host asks for them by name.
 */

const home = process.env.NIGHT_SHIFT_HOME!;
const dev = process.env.NIGHT_SHIFT_DEV === "1";
const version = process.env.NIGHT_SHIFT_VERSION ?? "0.0.0";
const headless = process.env.NIGHT_SHIFT_HEADLESS === "1";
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
  let notifier: Notifier | null = null;
  const publish = (topic: string, data: unknown) => {
    post({ type: "topic", topic, data });
    try {
      notifier?.onTopic(topic, data);
    } catch (e) {
      log(`notify: ${(e as Error).message}`);
    }
  };
  const registry = new Registry();
  for (const m of BUILTINS) registry.register(m);
  const pipe = newPipeName(home, dev);
  // The bridge runs as plain Node from this same executable (Electron with ELECTRON_RUN_AS_NODE).
  const bridgeScript = path.join(path.dirname(fileURLToPath(import.meta.url)), "bridge.js");
  const bridge = () =>
    fs.existsSync(bridgeScript) ? { command: process.execPath, args: [bridgeScript], env: { ELECTRON_RUN_AS_NODE: "1", NIGHT_SHIFT_PIPE: pipe } } : null;
  // Main keeps the focus (`ns run --only`) across host restarts: it hands it back here, and every change is posted to it.
  const publishAndKeepFocus = (topic: string, data: unknown) => {
    publish(topic, data);
    if (topic === "app.paused" && data && typeof data === "object" && "focus" in data) post({ type: "focus", ids: (data as { focus: string[] | null }).focus });
  };
  const engine = new Engine({ db: storage.db, home, registry, secrets, log, publish: publishAndKeepFocus, bridge });
  try {
    const ids = JSON.parse(process.env.NIGHT_SHIFT_FOCUS ?? "null") as unknown;
    if (Array.isArray(ids) && ids.length) engine.setFocus(ids.map(String));
  } catch {}
  const modulesDir = files.modules(home);
  const reloadModules = () => registry.loadFolder(modulesDir, (n, h) => engine.store.trusted(n, h), log);
  await reloadModules();
  engine.recover();
  // Once per start, so a change made while the app was closed is backed up; nothing changed means no commit.
  engine.backups.startAll();
  notifier = new Notifier(engine.store, (n) => post({ type: "notify", ...n }), Date.now, (a) => post({ type: "attention", ...a }));
  notifier.refreshAttention();
  const desktop = new DesktopBridge(post);

  const status = (): AppStatus => ({
    version,
    home,
    pid: process.pid,
    startedAt: startedAt.toISOString(),
    uptimeSec: Math.round((Date.now() - startedAt.getTime()) / 1000),
    node: process.versions.node,
    electron: process.versions.electron ?? null,
    paused: engine.paused,
    pausedProjects: engine.pausedProjects,
    pausedPipelines: engine.pausedPipelines,
    storage: storage.info,
    headless,
    focus: engine.focusIds,
  });
  const describer = new StepDescriber({ engine, log });
  engine.onPipelineChanged = (id) => describer.queue(id);
  const designer = new Designer({ engine, home, table: () => table, publish, bridge });
  const table: CommandTable = {
    ...coreCommands({
      status,
      setPaused: (p, project) => {
        if (project && !engine.store.getConfig("project", project)) throw new Error(`No project "${project}"`);
        if (project) engine.setProjectPaused(project, p);
        else engine.setPaused(p);
        publish("app.paused", { paused: p, project: project ?? null });
      },
      requestQuit: () => post({ type: "quit" }),
      publish,
      table: () => table,
    }),
    ...engineCommands({ engine, home, modulesDir, reloadModules }),
    ...desktopCommands({ desktop, notifier, store: engine.store, workDirs: (id) => engine.workDirs(id), running: () => engine.runningSteps(), home }),
    ...designCommands(designer),
    ...workCommands({ engine }),
    ...describeCommands({ engine, describer }),
    ...scriptCommands({ engine, home, execPath: process.execPath, electron: !!process.versions.electron }),
    ...assistantCommands({ engine, home, table: () => table, log }),
  };

  port.on("message", async (e: { data: HostRequest }) => {
    const m = e.data;
    if (m.type === "call") post({ type: "reply", id: m.id, ...(await dispatch(table, m.cmd, m.args, { origin: m.origin })) });
    else if (m.type === "secretReply") secrets.reply(m);
    else if (m.type === "desktopReply") desktop.reply(m);
    else if (m.type === "shutdown") void shutdown();
  });

  let server: net.Server | null = null;
  try {
    const token = ensureToken(files.token(home));
    server = await startPipeServer(
      pipe,
      token,
      () => table,
      async (token, op, args) => {
        if (op === "list") return engine.bridges.list(token);
        if (op === "call") return engine.bridges.call(token, String(args?.name ?? ""), args?.args);
        throw new Error("Unknown bridge request");
      },
      (t) => engine.bridges.known(t),
    );
    fs.writeFileSync(files.pipe(home), pipe, { mode: 0o600 });
    void ownerOnly(files.token(home)).catch((e) => log(`couldn't limit who can read the install token: ${(e as Error).message}`));
  } catch (e) {
    log(`pipe failed: ${(e as Error).message}`);
    if (headless) post({ type: "fatal", message: `Night Shift can't serve its command pipe: ${(e as Error).message}` });
    else post({ type: "notify", title: "The ns command and AI tools can't reach Night Shift", body: `Its command pipe couldn't be opened: ${(e as Error).message}. Restart Night Shift to try again.`, page: "home" });
  }

  const tick = setInterval(() => {
    try {
      engine.tick();
    } catch (e) {
      log(`tick: ${(e as Error).stack}`);
    }
  }, TICK_MS);
  // Steps without a description get one written in the background: once now, then every ten minutes.
  describer.sweep();
  const describeSweep = setInterval(() => describer.sweep(), 10 * 60 * 1000);
  // Once after an update: hides saved secrets in logs from before Night Shift did that itself.
  void maskOldLogs({ db: storage.db, store: engine.store, secrets: engine.secrets, home, busy: (id) => engine.busyWith(id), stopping: () => engine.stopping }).then(
    (r) => r && log(`old logs: hid saved secrets in ${r.rows} log entries and ${r.files} files${r.left ? `; ${r.left} files couldn't be changed, trying again at the next start` : ""}`),
    (e: Error) => log(`old logs: ${e.message}; trying again at the next start`),
  );
  // A small heartbeat so the UI can show the engine is alive.
  const beat = setInterval(() => publish("app.heartbeat", { at: new Date().toISOString(), uptimeSec: status().uptimeSec }), 5000);

  async function shutdown() {
    clearInterval(tick);
    clearInterval(beat);
    clearInterval(describeSweep);
    describer.stop();
    notifier?.stop();
    // Running steps are stopped (their AI runs killed) and their branches stay `running`, so the next start carries them on.
    await engine.shutdown(1500).catch(() => {});
    server?.close();
    await engine.gateway.closeAll().catch(() => {});
    storage.db?.close();
    log("host stopped");
    process.exit(0);
  }

  post({ type: "ready", pipe });
}

main().catch((e) => {
  log(`host failed: ${(e as Error).stack ?? e}`);
  post({ type: "fatal", message: `The engine couldn't start: ${(e as Error).message ?? e}` });
  // Long enough for the message to leave: an exit right away drops it.
  setTimeout(() => process.exit(1), 200);
});
