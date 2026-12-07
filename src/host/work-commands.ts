import type { Engine } from "../core/engine.js";
import type { WorkRow } from "../core/store.js";
import type { CommandTable } from "./commands.js";

/**
 * Read-only extras for the Work ledger: per item, the step it is at and what its
 * AI calls have cost so far. Kept apart from `work.list` so that command's result doesn't change.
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
}

export function workCommands(d: WorkCommandDeps): CommandTable {
  const s = d.engine.store;
  return {
    "work.ledger": {
      access: "read",
      summary: "Per work item: the worker for its stage, its latest model and its AI cost so far (filters: pipeline, limit).",
      run: (a: { pipeline?: string; limit?: number }): LedgerRow[] => {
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
        return s.listWork({ pipeline: a.pipeline || undefined, limit: a.limit }).map((w: WorkRow) => {
          const at = step.get(w.id) as { step: string } | undefined;
          const c = costs.get(w.id);
          return {
            id: w.id,
            worker: at?.step ?? null,
            model: c ? ((model.get(c.last) as { model: string | null } | undefined)?.model ?? null) : null,
            costUsd: c?.usd ?? null,
            calls: c?.n ?? 0,
          };
        });
      },
    },
  };
}
