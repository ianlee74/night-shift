/** Which listed pipelines "Stop all listed" and "Pause all listed" change, and the loop that runs them. */

export interface BulkRow {
  id: string;
  name: string;
  running: boolean;
  paused?: boolean;
  heldBy?: "all" | "project" | "pipeline" | "focus" | null;
}

/** Running pipelines (including running-and-paused), in list order. */
export const stoppable = <T extends BulkRow>(rows: T[]): T[] => rows.filter((r) => r.running);

/** Running pipelines that aren't paused and aren't held by `ns run --only`: what a row's Pause button accepts. */
export const pausable = <T extends BulkRow>(rows: T[]): T[] => rows.filter((r) => r.running && !r.paused && r.heldBy !== "focus");

/** `1 pipeline` / `3 pipelines`. */
export const countLabel = (n: number) => `${n} pipeline${n === 1 ? "" : "s"}`;

/** Calls `fn` for each row in order, even after a failure; throws one error naming the failures at the end. */
export async function runBulk(rows: BulkRow[], verb: string, fn: (id: string) => Promise<unknown>): Promise<void> {
  const failed: string[] = [];
  for (const r of rows) {
    try {
      await fn(r.id);
    } catch (e) {
      failed.push(`${r.name}: ${(e as Error).message}`);
    }
  }
  if (failed.length) throw new Error(`Couldn't ${verb} ${failed.length} of ${rows.length}: ${failed.join("; ")}`);
}
