/** What each choice in a Cancel dialog does, shown under the question in Work's Cancel dialog and the Assistant's cancel card. */
export interface CancelChoice {
  label: "Cancel and undo" | "Cancel and run again" | "Keep it";
  text: string;
  /** Why the choice can't be used now (a pause holds the pipeline), or absent. */
  off?: string;
}

/**
 * `pipeline` is the item's pipeline by name; `rerunHeld` says why Cancel and run again can't run now
 * (it makes a new item in that same pipeline, which a pause holds), or is null. `gone`: the pipeline
 * was deleted, so there's nothing to run it again in.
 */
export function cancelChoices(
  pipeline: string,
  rerunHeld: string | null,
  gone = false,
): CancelChoice[] {
  return [
    {
      label: "Cancel and undo",
      text: `Undoes what was done for it and ends it. ${pipeline} won't take it in again, but another pipeline whose trigger finds its source still can.`,
    },
    {
      label: "Cancel and run again",
      text: `Undoes it, then starts it over as a new item in ${pipeline}, from its source, with the pipeline as it is now (so a fixed step setting applies).`,
      ...(gone
        ? { off: `Off because ${pipeline} was deleted: there's no pipeline to start it over in.` }
        : rerunHeld
        ? {
            off: `Off because ${rerunHeld}: the new item would start in ${pipeline}. Use Cancel and undo now, or Run again after you Resume.`,
          }
        : {}),
    },
    {
      label: "Keep it",
      text: "Changes nothing: the item carries on where it is.",
    },
  ];
}

/** Why Cancel and run again can't run now, from work.show's heldBy (what pauses the item's pipeline), or null. */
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
