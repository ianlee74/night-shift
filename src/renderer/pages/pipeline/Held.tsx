import type { FlowGraph } from "../../../shared/flow";
import { Err } from "../../components";
import { call, cls, useAction } from "../../lib";
import { namedWorkers, type Pipeline, type Worker } from "./types";
import "./pipeline.css";

/**
 * Why a running pipeline isn't moving: one of its workers is set to Manual (it starts nothing
 * until someone presses start) or is turned off. Says which worker, how many items wait on it,
 * and offers the way out.
 */

export interface HeldBy {
  id: string;
  name: string;
  why: "manual" | "off";
  /** Work items waiting on it right now. */
  items: number[];
}

/** The workers holding a running pipeline's work back. Empty when it's stopped (then nothing runs anyway). */
export function heldBy(p: Pipeline, workers: Worker[], graph: FlowGraph | null): HeldBy[] {
  if (!p.automation) return [];
  const out = new Map<string, HeldBy>();
  for (const id of namedWorkers(p)) {
    const w = workers.find((x) => x.id === id);
    if (w && (!w.enabled || !w.automation)) out.set(id, { id, name: w.name, why: w.enabled ? "manual" : "off", items: [] });
  }
  // Also builders no route names (matched by what they accept), when work is waiting on them.
  for (const h of graph?.held ?? []) {
    if (h.pipeline !== p.id) continue;
    const w = workers.find((x) => x.id === h.worker);
    // The graph can be a moment older than the worker list: trust the list for the worker's state.
    if (w && w.enabled && w.automation) continue;
    out.set(h.worker, { id: h.worker, name: w?.name ?? h.name, why: w ? (w.enabled ? "manual" : "off") : h.why, items: h.items });
  }
  return [...out.values()];
}

/** "Running, but Builder is set to Manual · 2 waiting", for a list row. */
export function heldSummary(held: HeldBy[]): string {
  if (!held.length) return "";
  const n = held.reduce((a, h) => a + h.items.length, 0);
  const names = held.map((h) => `${h.name} is ${h.why === "manual" ? "set to Manual" : "turned off"}`).join(", ");
  return `but ${names}${n ? ` · ${n} waiting` : ""}`;
}

/** Sets a worker to Automatic (or back to Manual), keeping the rest of its config as it is now. */
export async function setWorkerAutomation(id: string, on: boolean) {
  const w = await call<Record<string, unknown>>("worker.show", { id });
  return call("worker.put", { config: { ...w, automation: on } });
}

export function HeldWarnings({ p, workers, graph, compact, named, onChanged }: { p: Pipeline; workers: Worker[]; graph: FlowGraph | null; compact?: boolean; /** Say which pipeline (where several are shown). */ named?: boolean; onChanged?(): void }) {
  const act = useAction();
  const held = heldBy(p, workers, graph);
  if (!held.length) return null;
  const done = () => onChanged?.();
  const manual = held.filter((h) => h.why === "manual");
  return (
    <div data-testid={`held-${p.id}`}>
      {held.map((h) => {
        const n = h.items.length;
        const waiting = n ? ` ${n} item${n > 1 ? "s are" : " is"} waiting on it.` : " Nothing is waiting on it yet.";
        return (
          <div key={h.id} className={cls("pl-held", compact && "compact")} role="status">
            <span className="msg">
              {named && <>{p.name}: </>}
              {h.why === "manual" ? (
                <>
                  <b>{h.name}</b> is set to Manual, so it starts nothing by itself.{waiting}
                </>
              ) : (
                <>
                  <b>{h.name}</b> is turned off, so work that reaches it stops there.{waiting}
                </>
              )}
            </span>
            {h.why === "manual" ? (
              <button disabled={act.busy} onClick={() => void act.run(() => setWorkerAutomation(h.id, true)).then(done)} data-testid={`let-run-${h.id}`}>
                Let {h.name} run
              </button>
            ) : (
              <button disabled={act.busy} onClick={() => void act.run(() => call("worker.enable", { id: h.id })).then(done)} data-testid={`turn-on-${h.id}`}>
                Turn {h.name} on
              </button>
            )}
            {h.why === "manual" && n > 0 && (
              <button
                disabled={act.busy}
                title="Starts the next step of each waiting item now. The worker stays Manual, so later steps wait again."
                onClick={() =>
                  void act
                    .run(async () => {
                      for (const id of h.items) await call("work.start-now", { id });
                    })
                    .then(done)
                }
                data-testid={`start-once-${h.id}`}
              >
                Start these once
              </button>
            )}
          </div>
        );
      })}
      {manual.length > 1 && (
        <div className={cls("pl-held", compact && "compact")}>
          <span className="msg">New and imported workers arrive set to Manual.</span>
          <button
            disabled={act.busy}
            onClick={() =>
              void act
                .run(async () => {
                  for (const h of manual) await setWorkerAutomation(h.id, true);
                })
                .then(done)
            }
            data-testid={`let-all-run-${p.id}`}
          >
            Let all {manual.length} run
          </button>
        </div>
      )}
      <Err error={act.error} />
    </div>
  );
}
