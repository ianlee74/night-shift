import type { Engine } from "../core/engine.js";
import type { WorkRow } from "../core/store.js";
import type { CommandTable } from "./commands.js";
import { workScope } from "./reports.js";
import { normRef } from "../shared/reference.js";

/**
 * Read-only extras for the Work ledger: per item, the step it is at, how long its steps have run
 * and what its AI calls have cost so far. Kept apart from `work.list` so that command's result doesn't change.
 */

export interface WorkCommandDeps {
  engine: Engine;
}

export interface LedgerRow {
  id: number;
  /** The step the item is at (or last ran). */
  worker: string | null;
  /** Model of the item's latest AI call. */
  model: string | null;
  /** Recorded cost of all its AI calls; null when it has none with a known cost. */
  costUsd: number | null;
  calls: number;
  /** Time its finished step runs took, summed (waits on you or on a timer aren't step runs). */
  runMs: number;
  /** When each of its step runs that is still running started; the screen adds the time since. */
  runningSince: number[];
}

export function workCommands(d: WorkCommandDeps): CommandTable {
  const s = d.engine.store;
  return {
    "work.ledger": {
      access: "read",
      summary: "Per work item: the step it's at, its latest model, how long its steps have run and its AI cost so far (filters: pipeline, project, active, stage, ref, limit).",
      run: (a: { pipeline?: string; project?: string; active?: boolean; stage?: string; limit?: number; ref?: string }): LedgerRow[] => {
        // The step each item is at now: its latest open (or else latest) step run.
        const step = s.db.prepare("SELECT step FROM step_runs WHERE work_id = ? ORDER BY (status = 'running') DESC, id DESC LIMIT 1");
        const costs = new Map(
          (
            s.db.prepare("SELECT work_id, SUM(cost_usd) AS usd, COUNT(*) AS n, MAX(id) AS last FROM ai_calls WHERE work_id IS NOT NULL GROUP BY work_id").all() as unknown as {
              work_id: number;
              usd: number | null;
              n: number;
              last: number;
            }[]
          ).map((r) => [r.work_id, r]),
        );
        const model = s.db.prepare("SELECT model FROM ai_calls WHERE id = ?");
        // Execution time: the summed length of its step runs, finished ones plus the start of each still running.
        const ran = s.db.prepare("SELECT COALESCE(SUM(ended_at - started_at), 0) AS ms FROM step_runs WHERE work_id = ? AND ended_at IS NOT NULL");
        const open = s.db.prepare("SELECT started_at FROM step_runs WHERE work_id = ? AND ended_at IS NULL AND status = 'running'");
        return s.listWork({ ...workScope(d.engine, a.pipeline || undefined, a.project || undefined), active: a.active, stage: a.stage || undefined, limit: a.limit, ref: a.ref ? normRef(String(a.ref)) : undefined }).map((w: WorkRow) => {
          const at = step.get(w.id) as { step: string } | undefined;
          const c = costs.get(w.id);
          return {
            id: w.id,
            worker: at?.step ?? null,
            model: c ? ((model.get(c.last) as { model: string | null } | undefined)?.model ?? null) : null,
            costUsd: c?.usd ?? null,
            calls: c?.n ?? 0,
            runMs: Math.max(0, Number((ran.get(w.id) as { ms: number }).ms)),
            runningSince: (open.all(w.id) as { started_at: number }[]).map((r) => r.started_at),
          };
        });
      },
    },
  };
}
