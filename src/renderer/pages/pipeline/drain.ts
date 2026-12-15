/**
 * The note next to Resume on a pipeline paused on its own: it takes in nothing, and its items finish.
 * `inFlight` counts the items still running or waiting on you; `needsYou` those waiting on you.
 */
export function drainLabel(inFlight: number, needsYou: number): { text: string; empty: boolean } {
  if (inFlight <= 0) return { text: "Empty", empty: true };
  if (needsYou >= inFlight) return { text: `${inFlight} waiting on you`, empty: false };
  return { text: `Finishing ${inFlight}`, empty: false };
}

/** The tooltip for the note. */
export function drainTitle(inFlight: number, needsYou: number): string {
  if (inFlight <= 0) return "Paused and empty: no items are in flight. Change the pipeline now if you want, then Resume to take in new work.";
  if (needsYou >= inFlight) return "Paused: nothing new comes in. The items left are in Needs you, so it won't empty until you answer them.";
  return `Paused: nothing new comes in. The ${inFlight} items already in it run through to the end. An item stopped before a step (Pause before, or a test item before an action) counts here until you let it go on: Live shows where they are.`;
}
