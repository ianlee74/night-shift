/** The Work screen's filter chips and the rule for which one it opens on. No React, so it is unit-tested. */

export type Chip = "all" | "active" | "needs" | "running" | "waiting" | "failed" | "done" | "cancelled";

export const CHIPS: { id: Chip; label: string; hint: string }[] = [
  { id: "all", label: "All", hint: "Every work item, newest first; more load as you scroll" },
  { id: "active", label: "Active", hint: "Not done, failed or cancelled" },
  { id: "needs", label: "Needs you", hint: "An Ask me, a failed step, a decision or an approval is waiting for you" },
  { id: "running", label: "Running", hint: "A step is running for it right now" },
  { id: "waiting", label: "Waiting", hint: "Active, not running and not waiting on you: queued, held, paused or waiting a while" },
  { id: "failed", label: "Failed", hint: "Stopped on an error" },
  { id: "done", label: "Done", hint: "Finished" },
  { id: "cancelled", label: "Cancelled", hint: "Cancelled by you" },
];

/** The stage a chip lists: the engine finds those, however far back. Null for chips that aren't one stage. */
export const stageOfChip = (c: Chip | null): string | null => (c === "failed" || c === "done" || c === "cancelled" ? c : null);

/** Whether every item a chip lists is always loaded (nothing that is still active is left out). */
export const allLoaded = (c: Chip | null): boolean => c === "active" || c === "needs" || c === "running" || c === "waiting";

/** The number on a chip. All, Failed, Done and Cancelled reach back further than what's loaded, so they show one only while they're open, with "+" when there is more. */
export function chipCount(c: Chip, on: boolean, n: number, more: boolean): string | null {
  if (allLoaded(c)) return String(n);
  if (c === "all" || !on) return null;
  return more ? `${n}+` : String(n);
}

/** The chip a link asks for, or null when it asks for none (the default applies). */
export function chipFor(nav: { page: string; params: Record<string, string | undefined> }): Chip | null {
  if (nav.page === "needs" || nav.params.stage === "needs_you") return "needs";
  if (nav.params.stage === "failed") return "failed";
  if (nav.params.stage === "done") return "done";
  if (nav.params.stage === "cancelled") return "cancelled";
  if (nav.params.stage === "running") return "active";
  if (nav.params.active === "1") return "active";
  if (nav.params.chip && CHIPS.some((c) => c.id === nav.params.chip)) return nav.params.chip as Chip;
  if (nav.params.id || nav.params.pipeline) return "all";
  return null;
}

/** The default when nothing was asked for: Needs you if anything in view waits on you. Null = not decided yet. */
export function defaultChip(openNeeds: readonly unknown[] | null, failed: boolean): Chip | null {
  if (openNeeds === null) return failed ? "all" : null;
  return openNeeds.length > 0 ? "needs" : "all";
}

/** The open needs Work shows: those in the chosen pipeline, and in the chosen project when one is. */
export function needsInView<N extends { pipeline?: string | null }>(needs: readonly N[], pipeline: string, projectId: string | null | undefined, has: (pipeline: string) => boolean): N[] {
  return needs.filter((n) => (!pipeline || n.pipeline === pipeline) && (!projectId || has(n.pipeline ?? "")));
}
