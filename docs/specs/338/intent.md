# Intent for #338: Assistant should be able to analyze unsaved changes

Source: the intent comment on the issue. Its open questions had no answers when this was written, so
the answers below are assumptions for the owner to confirm in review.

## Summary

Let the Assistant compare versions of a pipeline and explain what changed: the unsaved draft in the
editor against the saved version, and any two saved versions against each other.

## Type and rationale

Feature. Versions, a YAML difference view and the Assistant all exist, but the Assistant was never
given two versions to compare.

## Problem

The owner wants a review of their edits before saving, and a report of what changed between
historical versions. Today:

- With a pipeline open, a question sends the draft but leaves out the saved copy, and doesn't say
  whether there are unsaved changes. The AI has nothing to compare with.
- A plain question never attaches a saved version, and the AI can't fetch one itself.
- **Versions… → View** compares an old version only with the current one. **Compare** there covers
  cost and time, not settings.

## Accepted when

- With unsaved changes, "review my changes" describes what was added, removed and changed against the
  saved version, including changed values such as prompt text, and flags likely problems.
- With no unsaved changes, it says so.
- Asking to compare two versions by label (1.2.3 and 1.2.7) reports the differences between those
  two, whether or not either is current.
- An unknown version gets a clear message, not an invented answer.
- If a pipeline is too large to send whole, the answer says the comparison is incomplete.
- Comparing saves nothing and leaves the draft untouched.
- The user guide covers it.

## Open questions and the assumed answers

| Question | Assumed |
| --- | --- |
| Does "previous version" mean the latest saved version? | Yes, for unsaved changes. |
| Are plain questions enough, or is a slash command or button wanted? | Plain questions are enough. |
| Should comparing the draft with an older version work too? | Yes: name the version in the question. |
| Should layout-only moves and descriptions be ignored? | They aren't reported as changes, but when nothing else changed the answer says that is all that changed. |
| Should historical comparisons include cost and time? | No, settings only. **Versions… → Compare** covers cost and time. |
