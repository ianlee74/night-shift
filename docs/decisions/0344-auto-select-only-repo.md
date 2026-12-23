# 0344: New pipeline fills in the project's only repo (#344)

**What was built.** In **New pipeline → Start from a sample → Set up**, a project's only repo is filled in, with its connection and, when known, its checkout. The rule is a pure function, `autofill` (`src/renderer/pages/pipeline/sample-cart.ts`), which `NewPipeline.tsx` runs in an effect on Set up. It replaces the connection and checkout autofills inside `SampleSetup.tsx`. USER-GUIDE and SPEC were updated.

**Decisions taken** (the first three settle the intent's open questions, which nobody had answered; the owner should confirm them):
- When several connections fit, the project's only repo also selects its connection.
- A project with no boundary leaves the repo empty, even if the connection's account reaches only one.
- A repo that is the only one on the chosen connection is filled in, even if the project has others. This is wider than the issue's wording.
- An answer the user typed, picked or cleared is never overwritten, nor is one carried over by **New from latest**. `CartAnswers` records what the wizard filled in (`filled`) and what the user edited (`edited`).
- Filled-in answers are worked out again, or emptied, when the project, connection or repo changes. Choosing another project also reopens cleared answers. The last project's boundary is ignored while the new one loads, so its repo can't be left behind.
- When a sample asks for two repos on one connection (**Ask the bot**), only the first is filled in: the second is "the other app", which the user must name.
- A shared answer is filled in only when every sample using it would get the same value. Splitting copies who gave each answer; joining drops the samples' own.
- Two checkout behaviours changed on purpose: a typed one is no longer replaced when Set up is shown again, and a filled-in one no longer stays when the repo changes to one with no known path.
- `project.repo-choices` is called once by the wizard, not once per question, because it goes to the network.

**Alternatives turned down:**
- Keeping the autofills in each question: all three must be dropped or replaced together when the project changes.
- Filling in a repo from what the connection's account can reach: that list stays suggestions only.

**Notes:** the build reported a clean typecheck and `npm test` passing (1995 passed, 7 skipped; 14 new tests). `npm run e2e` failed both times, before the wizard opens: the fake `claude` exits with code 1 on the triage step. The engine, e2e and fixture files match `main`, but e2e wasn't run on `main` itself. The wizard was checked in the built app with a temporary e2e script instead, which passed and wasn't committed.
