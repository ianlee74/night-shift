import type { Step } from "./types.js";

/** A step as it streamed in, and the AI session it came from. */
export type LiveStep = Step & { session?: string };

/** How many of the live steps are kept. */
export const LIVE_KEPT = 300;

/** Adds a step that has just streamed in. */
export const addLive = (steps: LiveStep[], s: LiveStep): LiveStep[] => [...steps.slice(1 - LIVE_KEPT), s];

const sameStep = (a: Step, b: Step) => a.type === b.type && a.text === b.text;

/** `live` without the steps at its start that `saved` ends with. */
function after(live: LiveStep[], saved: Step[]): LiveStep[] {
  for (let n = Math.min(live.length, saved.length); n > 0; n--) {
    const from = saved.length - n;
    if (live.slice(0, n).every((s, i) => sameStep(s, saved[from + i]!))) return live.slice(n);
  }
  return live;
}

/**
 * The live steps that a transcript read just now doesn't have yet. A run's steps go to its file and to
 * the screen in the same order, but the file can be a moment behind: a session's transcript ends
 * somewhere in its live steps, and what comes after that point isn't in it. A run that moved to another
 * account goes on in a new session's file, while its live steps keep the first session's id.
 */
export function notSaved(live: LiveStep[], sessions: { session: string; steps?: Step[] }[]): LiveStep[] {
  const left = new Set<LiveStep>();
  const ids = new Set(live.map((s) => s.session));
  const moved = sessions.filter((s) => !ids.has(s.session));
  for (const id of ids) {
    let mine = live.filter((s) => s.session === id);
    for (const s of [...sessions.filter((x) => x.session === id), ...moved]) mine = after(mine, s.steps ?? []);
    for (const s of mine) left.add(s);
  }
  return live.filter((s) => left.has(s));
}
