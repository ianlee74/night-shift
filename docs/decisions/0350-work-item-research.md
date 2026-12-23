# 0350: Work item research starts with a summary (#350)

**What was built.** `/research`, typed or from Work's **Research** button, adds a card above the AI's answer: the item's number (opens it in Work) and title, its **Source** (opens in the browser), its **Pipeline**, and its **Stage** with the time of the research. The card is a new `research` conversation entry (`ResearchSummary.tsx`), saved with the conversation, so it is there when reopened from **History**. `work.research-data` now returns `item.ref`. USER-GUIDE and SPEC were updated. Tests: new `research-summary`; cases added to `assistant`.

**Decisions taken** (the first three are the intent's assumed answers; no answer from the owner was on record when the spec was written):
- "Feature ticket" means the item's source (issue, pull request, release or ticket), not a parent feature, which would need another lookup.
- The card also shows the pipeline and stage, but no description.
- History's list and conversation titles don't change.
- The card is built from stored data, not AI text, so its numbers and links can be trusted. The prompt tells the AI not to repeat it.
- It is a snapshot: it keeps the stage from the time of the research and says when that was. The link opens the item as it is now.
- `askAi` adds the card right before the call. A failed call keeps it, a refused question leaves none, and card and answer land in the same conversation.
- The host works out `item.ref`, because the `originData` it sends is cut to 4000 characters and may not parse.
- The source shows its full ref, not only `#350`, so it can't be mistaken for the work item's number.
- Only http(s) URLs become links, since they come from connectors. Made-up refs (test and scheduled items) aren't shown; their patterns copy the formats in `src/core/engine.ts` and must follow them.
- Not in the spec: work item links in the Assistant, `/work` list included, now leave full screen first, because Work is hidden behind it.
- Not in the spec: `when` moved to `src/renderer/when.ts` (re-exported from `lib.ts`), because tests are typechecked with `tsconfig.node.json`, which can't take `lib.ts`.

**Alternatives turned down:** a card for `/explain`, `/analyze` or plain questions, adding cards to older conversations, clickable links in AI answers, and sending the card to the AI with follow-up questions: all out of scope.

**Notes:** typecheck, build and the full test suite passed in the build session. The card was **not tried in the running app**: card order, both links, reopening from History, a failed AI call, narrow width and both themes still need checking by hand.
