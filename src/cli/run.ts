import { EXIT, type AppStatus, type CallResult } from "../shared/protocol.js";
import { diffEvents, jsonLine, leftIds, plainLine, render, summaryLine, TERM, type LimitRow, type NeedRow, type OverviewRow, type RunEvent, type Snapshot, type WorkRow } from "./dashboard.js";
import { table } from "./format.js";

/**
 * `ns run`: starts Night Shift headless (or attaches to it), starts pipelines, and shows what they
 * do: a live dashboard, plain lines, or NDJSON. It talks to the engine only through the pipe, so it
 * works against the normal desktop app too. The world is injected (`RunDeps`) so tests can drive it.
 */

export interface KeyInput {
  setRawMode?(on: boolean): unknown;
  resume(): unknown;
  pause(): unknown;
  on(ev: "data", f: (b: Buffer | string) => void): unknown;
  off(ev: "data", f: (b: Buffer | string) => void): unknown;
}
export interface SignalSource {
  on(sig: string, f: () => void): unknown;
  off(sig: string, f: () => void): unknown;
}
export interface RunDeps {
  home: string;
  version: string;
  token(): string | null;
  /** One command over the pipe. Rejects when the engine isn't there. */
  call(cmd: string, args?: unknown, timeoutMs?: number): Promise<CallResult>;
  /** Starts the app headless, detached. Returns an error message, or null. */
  spawnApp(): Promise<string | null>;
  sleep(ms: number): Promise<void>;
  now(): number;
  out(s: string): void;
  err(s: string): void;
  isTTY: boolean;
  columns(): number;
  rows(): number;
  stdin: KeyInput | null;
  signals: SignalSource;
  onResize?(f: () => void): () => void;
}
export interface RunOpts {
  names: string[];
  only: boolean;
  detach: boolean;
  untilIdle: boolean;
  plain: boolean;
  json: boolean;
  noColor: boolean;
  intervalSec: number;
}

type Reply = { ok: true; result: any } | { ok: false; message: string; gone: boolean };

const STOP_WAIT_MS = 15_000;
const START_WAIT_MS = 30_000;
const SUMMARY_EVERY_MS = 60_000;
const FINAL = new Set(["done", "failed", "cancelled"]);

export async function runPipelines(o: RunOpts, d: RunDeps): Promise<number> {
  if (o.only && !o.names.length) {
    d.err("--only needs at least one pipeline: ns run <pipeline>… --only");
    return EXIT.error;
  }
  if (o.detach && o.untilIdle) {
    d.err("--detach and --until-idle can't be used together.");
    return EXIT.error;
  }
  const interval = Math.max(1, Number.isFinite(o.intervalSec) ? o.intervalSec : 2) * 1000;
  const call = async (cmd: string, args?: unknown, timeoutMs?: number): Promise<Reply> => {
    try {
      const r = await d.call(cmd, args, timeoutMs);
      return r.ok ? { ok: true, result: r.result } : { ok: false, message: r.error.message, gone: false };
    } catch (e) {
      return { ok: false, message: (e as Error).message, gone: true };
    }
  };
  const alive = async () => !!d.token() && (await call("app.ping", {}, 1500)).ok;

  // 1. Attach or launch.
  let startedHere = false;
  if (await alive()) d.out("Attached to the running Night Shift.\n");
  else {
    startedHere = true;
    const failed = await d.spawnApp();
    if (failed) {
      d.err(failed);
      return EXIT.error;
    }
    const deadline = d.now() + START_WAIT_MS;
    for (;;) {
      if (await alive()) break;
      if (d.now() >= deadline) {
        d.err(`Night Shift didn't start headless; see ${d.home}/logs/host.log`);
        return EXIT.error;
      }
      await d.sleep(500);
    }
    d.out("Started Night Shift headless.\n");
  }
  const stopEngine = async () => {
    await call("app.stop", {});
    const until = d.now() + STOP_WAIT_MS;
    while (d.now() < until && (await alive())) await d.sleep(500);
  };

  // 2. Start the pipelines.
  const ids: string[] = [];
  for (const name of o.names) {
    const r = await call("pipeline.start", { id: name });
    if (!r.ok) {
      d.err(r.message);
      if (startedHere) await stopEngine();
      return EXIT.error;
    }
    ids.push(String(r.result?.id ?? name));
  }
  let focusSet = false;
  if (o.only) {
    const r = await call("pipeline.focus", { ids });
    if (!r.ok) {
      d.err(r.message);
      if (startedHere) await stopEngine();
      return EXIT.error;
    }
    focusSet = true;
  }

  // 3. Detach: a summary and out.
  if (o.detach) {
    const r = await call("pipeline.overview", {});
    if (r.ok) d.out(`${table((r.result as OverviewRow[]).filter((x) => !ids.length || ids.includes(x.id)) as unknown as Record<string, unknown>[], ["id", "name", "running", "inFlight", "needsYou", "today", "errors"])}\n`);
    d.out(`Night Shift keeps running; \`ns stop\` ends it.\n`);
    if (focusSet) d.out(`Focus stays on: ${ids.join(", ")}. Lift it with \`ns pipeline focus --clear\`.\n`);
    return EXIT.ok;
  }

  // The pipelines in view: the named ones, or every running one.
  const poll = async (): Promise<Snapshot | null> => {
    const [st, ov, wl, nl, ll] = await Promise.all([call("app.status", {}), call("pipeline.overview", {}), call("work.list", { active: true, limit: 200 }), call("needs.list", {}), call("limits.list", {})]);
    if (!st.ok || !ov.ok || !wl.ok || !nl.ok || !ll.ok) return null;
    const pipelines = ov.result as OverviewRow[];
    const view = ids.length ? ids : pipelines.filter((p) => p.running).map((p) => p.id);
    const items = (wl.result as WorkRow[]).filter((w) => view.includes(w.pipeline));
    const needs = (nl.result as NeedRow[]).filter((n) => !n.pipeline || view.includes(n.pipeline));
    return { at: d.now(), status: st.result as AppStatus, pipelines, view, items, needs, limits: ll.result as LimitRow[] };
  };

  // --until-idle bookkeeping: an item is tracked once seen; its last stage decides the verdict.
  const stages = new Map<number, string>();
  let prev: Snapshot | null = null;
  if (o.untilIdle) {
    const first = await poll();
    const targets = ids.length ? ids : (first?.view ?? []);
    if (!targets.length) {
      d.out("Nothing to run.\n");
      if (startedHere) await stopEngine();
      return EXIT.ok;
    }
    // Items already active count too; the first poll is the baseline the next one is compared with.
    for (const w of first?.items ?? []) stages.set(w.id, w.stage);
    prev = first;
    for (const id of targets) {
      const r = await call("pipeline.check-now", { id });
      if (!r.ok) d.err(`${id}: ${r.message}`);
    }
  }

  // 5. Quitting and the terminal. `ctl` is read across awaits and set from key and signal handlers.
  const ctl: { action: "quit" | "detach" | null; wake: (() => void) | null; refresh: boolean; current: Snapshot | null } = { action: null, wake: null, refresh: false, current: null };
  const request = (a: "quit" | "detach") => {
    ctl.action ??= a;
    ctl.wake?.();
  };
  const poke = () => {
    ctl.refresh = true;
    ctl.wake?.();
  };
  const dashboard = d.isTTY && !o.plain && !o.json && !!d.stdin;
  const onKey = (b: Buffer | string) => {
    const s = typeof b === "string" ? b : b.toString("latin1");
    if (s.includes("\x03") || /^[qQ]/.test(s)) request("quit");
    else if (/^[dD]/.test(s)) request("detach");
    else if (/^[rR]/.test(s)) poke();
    else if (/^[pP]/.test(s) && ctl.current) void call(ctl.current.status.paused ? "app.resume" : "app.pause", {}).then(poke);
  };
  const onSignal = () => request("quit");
  const sigs = ["SIGINT", "SIGTERM", "SIGHUP"];
  let restored = false;
  const restoreTerminal = () => {
    if (restored || !dashboard) return;
    restored = true;
    try {
      d.stdin?.setRawMode?.(false);
      d.stdin?.off("data", onKey);
      d.stdin?.pause();
    } catch {}
    d.out(TERM.leave);
  };
  for (const s of sigs) d.signals.on(s, onSignal);
  if (dashboard) {
    d.signals.on("exit", restoreTerminal);
    d.out(TERM.enter);
    d.stdin!.setRawMode?.(true);
    d.stdin!.resume();
    d.stdin!.on("data", onKey);
  }
  const offResize = dashboard ? d.onResize?.(poke) : undefined;

  const events: RunEvent[] = [];
  const emit = (list: RunEvent[]) => {
    for (const e of list) {
      events.push(e);
      if (!dashboard) d.out(`${o.json ? jsonLine(e) : plainLine(e)}\n`);
    }
    if (events.length > 200) events.splice(0, events.length - 200);
  };
  const draw = () => {
    if (!dashboard || !ctl.current) return;
    const text = render(ctl.current, { width: d.columns(), height: d.rows(), color: !o.noColor, home: d.home, version: d.version || undefined, events });
    d.out(`${TERM.home}${text.split("\n").map((l) => `${l}\x1b[K`).join("\n")}\x1b[J`);
  };

  let code: number = EXIT.ok;
  let lost = 0;
  let idle = 0;
  let gone = false;
  let lastSummary = -Infinity;
  const nap = (ms: number) => Promise.race([d.sleep(ms), new Promise<void>((r) => (ctl.wake = r))]);
  try {
    while (!ctl.action) {
      const snap = await poll();
      if (!snap) {
        if (++lost >= 2) {
          gone = true;
          break;
        }
      } else {
        lost = 0;
        ctl.current = snap;
        const finals: Record<number, string> = {};
        for (const id of leftIds(prev, snap)) {
          const r = await call("work.show", { id });
          finals[id] = r.ok ? String(r.result?.stage ?? r.result?.work?.stage ?? "finished") : "finished";
          stages.set(id, finals[id]!);
        }
        if (!prev || snap.at - lastSummary >= SUMMARY_EVERY_MS) {
          lastSummary = snap.at;
          if (!dashboard && !o.json) d.out(`${summaryLine(snap)}\n`);
        }
        emit(diffEvents(prev, snap, finals));
        for (const w of snap.items) stages.set(w.id, w.stage);
        prev = snap;
        draw();
        if (o.untilIdle) {
          const busy = [...stages.values()].some((s) => s !== "needs_you" && !FINAL.has(s));
          idle = busy ? 0 : idle + 1;
          if (idle >= 2) break;
        }
      }
      if (ctl.action) break;
      ctl.refresh = false;
      await nap(interval);
      if (ctl.refresh && !ctl.action) {
        const again = await poll();
        if (again) {
          ctl.current = again;
          draw();
        }
      }
    }
  } finally {
    offResize?.();
    for (const s of sigs) d.signals.off(s, onSignal);
    restoreTerminal();
    d.signals.off("exit", restoreTerminal);
  }

  if (gone) {
    d.err("The engine stopped.");
    return EXIT.notRunning;
  }
  if (o.untilIdle && !ctl.action) {
    // The verdict: done is 0; failed, cancelled or an error waiting is 1; only questions waiting is 4.
    const waiting = (ctl.current?.needs ?? []).filter((n) => stages.get(n.work_id) === "needs_you");
    const bad = [...stages.entries()].filter(([, s]) => s === "failed" || s === "cancelled").length;
    const errors = waiting.filter((n) => n.kind === "error");
    for (const n of waiting) d.out(`#${n.work_id} waits: ${n.kind === "error" ? "error" : n.actions?.length ? "approval" : n.kind} "${n.question.replace(/\s+/g, " ").slice(0, 160)}" (${n.kind === "error" ? `ns work retry ${n.work_id} | ns work cancel ${n.work_id}` : n.actions?.length ? `ns approve ${n.id}` : `ns answer ${n.id} "text"`})\n`);
    code = bad || errors.length ? EXIT.error : waiting.length ? EXIT.waiting : EXIT.ok;
    d.out(`${[...stages.values()].filter((s) => s === "done").length} done, ${bad} failed or cancelled, ${waiting.length} waiting on you.\n`);
    if (startedHere) await stopEngine();
    return code;
  }

  // Ending: quit clears this run's focus and stops an engine it started; detach leaves everything.
  if (ctl.action === "detach") {
    d.out("Detached; Night Shift keeps running. `ns stop` ends it.\n");
    if (focusSet) d.out(`Focus stays on: ${ids.join(", ")}. Lift it with \`ns pipeline focus --clear\`.\n`);
    return EXIT.ok;
  }
  if (focusSet) await call("pipeline.focus", { ids: null });
  if (startedHere) {
    await stopEngine();
    d.out("Stopped Night Shift.\n");
  } else d.out("Left; Night Shift keeps running.\n");
  return code;
}
