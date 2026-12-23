import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The stop signal of the read a connector is doing, carried by async context so a client deep inside
 * it needs no extra argument (docs/STEP-STANDARD.md, rule 6). Only reads have one: a write that's
 * under way is never cut off, since nobody could then say whether it happened.
 */
const current = new AsyncLocalStorage<AbortSignal | undefined>();

export const withSignal = <T>(signal: AbortSignal | undefined, run: () => T): T => current.run(signal, run);

/** Runs something several callers share (a cached reply, a sign-in): one of them stopping must not end it for the others. */
export const shared = <T>(run: () => T): T => current.run(undefined, run);

/** A network call's signal: its own time limit, and the step being stopped. */
export function callSignal(ms: number): AbortSignal {
  const s = current.getStore();
  return s ? AbortSignal.any([s, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
}
