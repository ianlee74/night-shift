import type { Engine } from "../core/engine.js";
import type { WorkRow } from "../core/store.js";
import type { CommandTable } from "./commands.js";

/**
 * Read-only extras for the Work ledger: per item, the worker that acts in its stage and what its
 * AI calls have cost so far. Kept apart from `work.list` so that command's result doesn't change.
 */

export interface WorkCommandDeps {
  engine: Engine;
}

export interface LedgerRow {
  id: number;
  /** Name of the worker that acts in the item's stage (the stage it stopped in, for needs you and failed). */
  worker: string | null;
  /** Model of the item's latest AI call. */
  model: string | null;
  /** Recorded cost of all its AI calls; null when it has none with a known cost. */
  costUsd: number | null;
  calls: number;
}

const ROLE_COLUMN: Record<string, "triage_worker" | "builder" | "outlet" | "monitor"> = {
  intake: "triage_worker",
  triaging: "triage_worker",
  ready: "builder",
  waiting: "builder",
  building: "builder",
  verifying: "builder",
  delivering: "outlet",
  monitoring: "monitor",
};

export function workCommands(d: WorkCommandDeps): CommandTable {
  const s = d.engine.store;
  return {
    "work.ledger": {
      access: "read",
      summary: "Per work item: the worker for its stage, its latest model and its AI cost so far (filters: pipeline, limit).",
      run: (a: { pipeline?: string; limit?: number }): LedgerRow[] => {
        const names = new Map(s.listConfig("worker").map((w) => [w.id, w.name]));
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
          const col = ROLE_COLUMN[w.stage] ?? ROLE_COLUMN[w.resume_stage ?? ""];
          const worker = col ? w[col] : null;
          const c = costs.get(w.id);
          return {
            id: w.id,
            worker: worker ? (names.get(worker) ?? worker) : null,
            model: c ? ((model.get(c.last) as { model: string | null } | undefined)?.model ?? null) : null,
            costUsd: c?.usd ?? null,
            calls: c?.n ?? 0,
          };
        });
      },
    },
  };
}
