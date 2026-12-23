# Intent for #350: Work item research

This is the intent comment on the issue, with its open questions settled. Nobody had answered them
when this spec was written, so each one uses the assumption the intent comment gave. The owner can
change any of them by reviewing the spec PR.

## Summary

Start every work item research conversation in the Assistant with a short summary of the work item:
its number and title, the source ticket's number, and links to both the work item in Night Shift
and the source ticket. It must still be there when the conversation is reopened from **History**.

## Type and rationale

Feature. Research works as designed (#209); this adds an identifying header.

## Problem

The **Research** button starts a new conversation and submits `/research <id>`. The conversation
then shows only that command and the AI's answer. Nothing reliably says which item or ticket it is
about, or links to them, so an old conversation is hard to trace back.

## Open questions, settled by assumption

1. **What are the "feature number" and "feature ticket"?** The item's source: the issue, pull
   request, release or ticket it came from. Not a parent feature.
2. **Should the summary include more?** Yes, briefly: the pipeline and the stage, both as they were
   when the research was run. No description.
3. **Should History's conversation list show the item's number and title?** No, out of scope.

## Acceptance

- The summary comes before the AI's answer, both from the **Research** button and from a typed
  `/research`.
- It shows the work item's number and title, and the source number when there is one.
- The work item link opens that item in Work; the source link opens the source's URL in the browser.
- Items with no source, or no source URL, show no broken or empty link.
- The summary and its working links remain after reopening the conversation from **History**.
- The summary still shows if the AI call fails.
- Numbers and links come from stored item data, not AI text.
