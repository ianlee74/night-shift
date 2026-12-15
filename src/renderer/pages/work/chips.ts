/** The Work screen's filter chips and the rule for which one it opens on. No React, so it is unit-tested. */

export type Chip = "all" | "active" | "needs" | "running" | "waiting" | "failed" | "done";

export const CHIPS: { id: Chip; label: string; hint: string }[] = [
  { id: "all", label: "All", hint: "Every work item, newest first; more load as you scroll" },
  { id: "active", label: "Active", hint: "Not done, failed or cancelled" },
  { id: "needs", label: "Needs you", hint: "An Ask me, a failed step, a decision or an approval is waiting for you" },
  { id: "running", label: "Running", hint: "A step is running for it right now" },
  { id: "waiting", label: "Waiting", hint: "Active, not running and not waiting on you: queued, held, paused or waiting a while" },
  { id: "failed", label: "Failed", hint: "Stopped on an error" },
  { id: "done", label: "Done", hint: "Finished" },
];

/** The chip a link asks for, or null when it asks for none (the default applies). */
export function chipFor(nav: { page: string; params: Record<string, string | undefined> }): Chip | null {
  if (nav.page === "needs" || nav.params.stage === "needs_you") return "needs";
  if (nav.params.stage === "failed") return "failed";
  if (nav.params.stage === "done") return "done";
  if (nav.params.active === "1") return "active";
  if (nav.params.chip && CHIPS.some((c) => c.id === nav.params.chip)) return nav.params.chip as Chip;
  if (nav.params.id || nav.params.stage || nav.params.pipeline) return "all";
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
