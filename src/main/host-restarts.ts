/**
 * When a stopped engine is started again. One that ran for a while restarts at once; one that keeps
 * stopping soon after its start waits longer each time, and after five in a row the owner is asked.
 */
const WAITS = [1000, 2000, 5000, 15_000, 30_000];
/** An engine that ran this long had started properly, so what stopped it is a new problem. */
const STEADY_MS = 2 * 60_000;

export class HostRestarts {
  private quick = 0;

  /** How long to wait before the next start, or null to stop trying and ask. */
  next(upMs: number): number | null {
    if (upMs >= STEADY_MS) this.quick = 0;
    return WAITS[this.quick++] ?? null;
  }

  /** The owner said Try again. */
  reset() {
    this.quick = 0;
  }
}
