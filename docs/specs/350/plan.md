# Plan for #350: Work item research

1. **Return the source reference from the host.**
   - Files: `src/host/engine-commands.ts`, `test/assistant.test.ts`.
   - Add `ref` to `item` in `work.research-data`, null without an origin connector. `itemRef` and
     `safeJson` are already imported.
   - Check: the new `work.research-data` tests pass, and the existing one still finds the result
     under 40,000 characters.

2. **Build the snapshot and the card.**
   - Files: `src/renderer/assistant/ResearchSummary.tsx` (new), `src/renderer/assistant/assistant.css`,
     `test/research-summary.test.ts` (new).
   - Write `ResearchInfo`, `researchSummary` and the `ResearchSummary` component, with the source rules
     from spec.md and the layout from design.md. Reuse `.as-entry` and `.as-card`; add CSS only for the
     rows.
   - Check: `npx vitest run test/research-summary.test.ts`.

3. **Add the card to the conversation.**
   - Files: `src/renderer/assistant/Assistant.tsx`, `test/assistant.test.ts`.
   - Add the `research` kind to `Entry` and its case to `EntryView`.
   - Give `askAi` the optional `about`, and add the entry after the `asking` check and right before the
     `thinking` entry.
   - In the research branch of `runSkill`, add `ref` and `origin.url` to the type of `w`, build `about`
     and pass it to `askAi`. That call is shared with other skills, so declare `about` beside `item`.
   - Add a sentence about the card to the `/research` part of the comment at the top of the file.
   - Add the save and reopen test.
   - Check: `npm run typecheck` and `npx vitest run test/assistant.test.ts`.

4. **Stop the AI repeating the card.**
   - Files: `src/host/assistant.ts`, `test/assistant.test.ts`.
   - Add the sentence from spec.md to the `research` prompt, after "Start with one line: where it is
     now and why."
   - Check: the prompt test passes.

5. **Update the docs.**
   - Files: `docs/USER-GUIDE.md`, `docs/SPEC.md`.
   - User guide: the **Research** action and `/research`, as in design.md.
   - SPEC.md, the **Research** entry: `item.ref`, the `research` entry kind (a snapshot, saved with the
     conversation), that `askAi` adds it before the call, and that only http(s) URLs become links.
   - Check: `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.

6. **Check everything.**
   - Run `npm run typecheck` and `npm test`.
   - In the app:
     - Click **Research** on an item from a GitHub issue. The card shows above the answer; the item link
       opens Work and the source link opens the browser.
     - Type `/research <id>` for the same item: same card.
     - Research an item from a schedule trigger with no web address: no **Source** row.
     - Make the AI call fail (for example, with a provider that has a wrong key): the card stays above
       the error.
     - Start a new conversation, restart the app and reopen the first one from **History**: the card is
       there and both links work.
     - Look at the card at the panel's narrowest width, and in both themes.
