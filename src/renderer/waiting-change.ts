/**
 * A change the Assistant made to a pipeline whose canvas isn't open: it waits here until that canvas
 * has loaded the pipeline, and whoever left it hears how it went. It was made for one version of the
 * pipeline, so it's never put on another.
 */

/** A short fingerprint of a pipeline config, to tell whether it changed since a change was offered. */
export function fingerprint(v: unknown): string {
  const s = JSON.stringify(v ?? null);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return `${s.length.toString(36)}-${(h >>> 0).toString(36)}`;
}

/** It's in the editor; or the pipeline had changed by then; or the canvas closed (or another change was left) first. */
export type Put = "in" | "changed" | "closed";

let waiting: { pipeline: string; config: unknown; base: string; done(p: Put): void } | null = null;

/** Leaves a change for the pipeline's canvas to take once it has loaded. `base` is the fingerprint of the pipeline it was made for. */
export function offerChange(pipeline: string, config: unknown, base: string): Promise<Put> {
  waiting?.done("closed");
  return new Promise((done) => {
    waiting = { pipeline, config, base, done };
  });
}

/** The canvas has loaded the pipeline (`now`): puts the change waiting for it in with `apply`, if it still fits. */
export function takeChange(pipeline: string, now: unknown, apply: (config: unknown) => void): void {
  const w = waiting;
  if (w?.pipeline !== pipeline) return;
  waiting = null;
  if (fingerprint(now) !== w.base) return w.done("changed");
  apply(w.config);
  w.done("in");
}

/** The canvas closed before it could take a change left for it. */
export function dropChange(pipeline: string): void {
  if (waiting?.pipeline !== pipeline) return;
  waiting.done("closed");
  waiting = null;
}
