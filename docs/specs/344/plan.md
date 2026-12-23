# Plan for #344

Build these steps in order. Run `npm run typecheck` and `npm test` before each commit.

1. **Answers that remember who gave them.**
   - Files: `src/renderer/pages/pipeline/sample-cart.ts`, `test/sample-cart.test.ts`.
   - Add `filled`, `edited` and `project` to `CartAnswers` (optional), and the slot helper.
   - Add `setShared`, `setOwn`, `splitAnswers` and `joinAnswers`. The last two take over the logic of
     the inline `setSplit` callback in `NewPipeline.tsx`.
   - Check: new tests for edits, split and join (spec test 10) pass, and the existing ones still do.

2. **The autofill rule.**
   - Files: `src/renderer/pages/pipeline/sample-cart.ts`, `test/sample-cart.test.ts`.
   - Add `autofill(cart, answers, ctx)`: connections, then repos, then checkouts, as in the spec's
     Behaviour section.
   - Check: spec tests 1 to 13 pass.

3. **Wire it into the wizard.** One commit, so that the old and new autofills never run together.
   - `src/renderer/pages/pipeline/SampleChooser.tsx`: add `loaded` to what `useNeeds` returns.
   - `src/renderer/pages/pipeline/NewPipeline.tsx`:
     - add `id` to the `project.show` type, and use its workspace only when the id is the chosen
       project's;
     - call `useNeeds` and `project.repo-choices` here;
     - run `autofill` in an effect on Set up, once `needs.loaded`;
     - use the step 1 functions for `setShared`, `setOwn` and `setSplit`;
     - leave the New from latest seeding as a full replacement.
   - `src/renderer/pages/pipeline/SampleSetup.tsx`: take the needs and repo choices as props. Remove
     from `Question` the two autofill effects, the `touched` ref and the `project.repo-choices` call.
     The suggestions stay as they are.
   - Check: `npm run typecheck` and `npm test` pass; then step 5.

4. **Docs.**
   - Files: `docs/USER-GUIDE.md` (the Set up field list; wording in `design.md`), `docs/SPEC.md` (the
     **New pipeline** wizard paragraph: Set up fills in connections, repos and checkouts from the
     project with `autofill`, and never over the user's answers).
   - Check: `test/user-guide.test.ts` and `test/doc-links.test.ts` pass.

5. **Check by hand** in `npm run dev`, with two GitHub connections, a project A with one repo that has
   a checkout, a project B with a different single repo, and a project C with no boundary. Use
   **Issue to PR** unless another sample is named.
   - Project A: connection, repo and checkout are filled in on reaching Set up.
   - Clear the repo, go back to Choose and forward again: it is still empty.
   - Fill in from A, go back, choose B: B's answers are there, and none of A's.
   - The same with C, and with **A new project**: the repo and checkout are empty.
   - Type a repo in A, then choose B: the typed repo stays.
   - Two SDLC samples, **Answer differently for one of them**: both have the repo, and changing one
     leaves the other.
   - **Ask the bot**: App A is filled in, App B is empty.
   - **New from latest…** on a pipeline whose repo isn't the project's only one: its own answers stay.
   - Finally run `npm run e2e`.
