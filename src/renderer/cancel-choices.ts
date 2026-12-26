/** The one question a Cancel asks, in Work's Cancel dialog and the Assistant's cancel card. */
export const CANCEL_QUESTION = "Should Night Shift pick it up again later?";

/** The button that closes the dialog without cancelling: a failed item isn't running. */
export const keepLabel = (stage: string) => (stage === "failed" ? "Leave it as it is" : "Keep running");

/** One answer to {@link CANCEL_QUESTION}. `id` is the work.cancel flag it sets (retry: true or never: true). */
export interface CancelChoice {
  id: "retry" | "never";
  title: string;
  text: string;
}

/** The two answers, for the item's pipeline (by name). The first is the default. */
export function cancelChoices(pipeline: string): CancelChoice[] {
  return [
    {
      id: "retry",
      title: "Yes, it can be picked up again",
      text: `${pipeline} takes it in again at its next check if the source still matches, as a new item with the pipeline as it is now.`,
    },
    {
      id: "never",
      title: "No, never run it again here",
      text: `${pipeline} leaves this source alone from now on, even if it still matches. Other pipelines can still take it.`,
    },
  ];
}

/**
 * Where the item came from, for the line under the dialog's title: the issue type and number
 * ("Feature #331", "Pull request #12"), else the source's ref.
 */
export function sourceLabel(origin: { ref: string; data?: unknown } | undefined): string | null {
  if (!origin) return null;
  const d = (origin.data ?? {}) as { kind?: string; number?: number; type?: string | { name?: string } | null };
  const type = typeof d.type === "string" ? d.type : d.type?.name;
  if (typeof d.number === "number") return `${type || (d.kind === "pr" ? "Pull request" : "Issue")} #${d.number}`;
  return origin.ref || null;
}

/** Why Run again can't run now, from work.show's heldBy (what pauses the item's pipeline), or null. */
export function rerunHeldText(
  heldBy: string | null | undefined,
  pipeline: string,
): string | null {
  if (heldBy === "all") return "Night Shift is paused";
  if (heldBy === "project") return "its project is paused";
  if (heldBy === "pipeline") return `${pipeline} is paused`;
  if (heldBy === "focus") return "its pipeline isn't in this `ns run --only`";
  return null;
}
