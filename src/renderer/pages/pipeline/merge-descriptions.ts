import type { Pipeline } from "./types.js";

/**
 * AI fills step descriptions after a save. When one lands while the draft has unsaved edits, copy it
 * into the draft so the next save doesn't erase it. A description the user cleared (the saved step
 * had one before, the draft doesn't) stays cleared. Returns the draft itself when nothing changes.
 */
export function mergeDescriptions(draft: Pipeline, prevSaved: Pipeline | undefined, nextSaved: Pipeline | undefined): Pipeline {
  if (!prevSaved || !nextSaved) return draft;
  let changed = false;
  const steps = draft.steps.map((s) => {
    if (s.description?.trim()) return s;
    const before = prevSaved.steps.find((x) => x.id === s.id);
    const after = nextSaved.steps.find((x) => x.id === s.id);
    if (!before || before.description?.trim() || !after?.description?.trim()) return s;
    changed = true;
    return { ...s, description: after.description };
  });
  return changed ? { ...draft, steps } : draft;
}
