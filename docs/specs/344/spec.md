---
issue: 344
type: Feature
risk: medium
files_touched:
  - src/renderer/pages/pipeline/sample-cart.ts
  - src/renderer/pages/pipeline/NewPipeline.tsx
  - src/renderer/pages/pipeline/SampleSetup.tsx
  - src/renderer/pages/pipeline/SampleChooser.tsx
  - test/sample-cart.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
---

# Spec for #344: Auto-select the repo when creating a new pipeline

## Goal

In **New pipeline → Start from a sample → Set up**, a project with one repo needs no typing for the
repo: the wizard fills it in, with its connection and its checkout when they are known. An answer
the user gave is never overwritten.

## Scope

- Filling in `repo` questions from the project's boundary (`workspace.repos`).
- Selecting the connection of the project's only repo when several connections fit.
- Moving the two existing autofills (lone connection, known checkout) out of `Question` and into the
  same rule, so that all three are dropped or replaced together when the project changes.

## Non-goals

- The other starting points (Assistant, empty, copy, import). They don't ask for a repo.
- Filling in a repo from what the connection's account can reach. That list stays suggestions only.
- Channels, folders and text questions.
- The command line (`ns example add`), engine commands, stored config and the sample files.

## Behaviour

"The project" is the one chosen in step 1. "Fitting connections" are the enabled connections that
match the question, as today (`useNeeds().fits`).

### What is filled in

Questions with a default aren't asked, and are ignored here. For the rest, in this order:

1. **Connection**
   - Exactly one connection fits: that one, as today.
   - Otherwise, if the project has exactly one repo, the repo's connection fits, and a repo question
     that may be filled in (see 2) belongs to this connection question: the repo's connection.
   - Otherwise nothing.
2. **Repo**, once its connection has an answer
   - The project has exactly one repo on that connection: that repo, spelled as the project has it.
     Repos on other connections don't count. Names are compared without regard to case, so the same
     repo listed twice counts once.
   - Otherwise nothing.
   - If a sample asks for several repos on one connection question, only the first, in the sample's
     order, may be filled in. In **Ask the bot**, **App A repo** is filled in and **App B repo**, "the
     other app", is left to the user.
3. **Checkout**, once its repo has an answer: the first path found for that repo, ignoring case, in
   the project's entry (the one on the chosen connection first), then the checkouts Night Shift
   knows, then the connections' repo lists. These are the sources used today.

A shared question is filled in only when every sample using that answer gets the same value from
these rules. For a repo, it must also be the first repo question in each of them.

### What is never overwritten

An answer is in one of three states:

| State | Meaning | Autofill may |
|---|---|---|
| Open | empty, and not cleared by the user | fill it in |
| Filled | the wizard put the current value in | replace it, or empty it when the rules no longer give a value |
| The user's | typed, picked, cleared, or carried over by **New from latest** | do nothing |

- Any edit makes the answer the user's, including picking the same value from the suggestions.
- A cleared answer stays empty when the user types elsewhere, changes page, or goes to another step
  and back, as long as the project is the same.
- Changing the repo re-evaluates a **filled** checkout: it becomes the new repo's path, or empty when
  none is known. A checkout the user typed stays.
- Changing the connection does the same to a **filled** repo.

### Changing the project

- Filled connections, repos and checkouts are worked out again for the new project. Any that the
  rules no longer give a value for are emptied.
- Answers with text that are the user's stay.
- Answers the user cleared become open again, since the new project may have something to offer.
- Until the new project has loaded, or when it is a new one with no config, it counts as having no
  repos. The previous project's boundary is never used, neither for filling in nor for suggestions.

### Split answers

- **Answer differently for one of them** copies the shared answers to each sample along with their
  state, so a filled repo is still filled and a cleared one stays cleared. The rules then apply to
  each sample's own answers.
- **Use the same answers for all of them** drops the page's own answers and their state. The shared
  answers and state count again, and are re-evaluated.

## Design

The rule is a pure function in `sample-cart.ts`. `NewPipeline` holds the state and runs the rule.

**State.** `CartAnswers` gets optional fields, so existing literals still typecheck:

```ts
/** Values Set up filled in itself, by slot. Only counts while the answer still equals it. */
filled?: Record<string, string>;
/** Slots the user has edited (or cleared). */
edited?: Record<string, true>;
/** The project the answers were last filled in for ("" for a new one). */
project?: string;
```

A slot is one stored answer: shared (by question key) or own (by sample id and input id). A sample's
question uses its own slot when `own[sample][input]` is defined, else the shared one, as `answersFor`
does. Slot ids must keep the two kinds apart.

**Functions**, all pure, in `sample-cart.ts`:

- `setShared(a, key, value)` and `setOwn(a, sample, input, value)`: store an edit by the user, mark
  the slot edited and remove its `filled` entry.
- `splitAnswers(a, samples, keys)` and `joinAnswers(a, samples, keys)`: what the `setSplit` callback
  in `NewPipeline` does inline today, also copying or dropping the slots' state.
- `autofill(cart, a, ctx)`: applies the rules above to every sample in the cart, not only the page
  shown, with connections first, then repos, then checkouts. `ctx` has:
  - `project: string`;
  - `workspace?: Workspace`;
  - `connections(i): string[]`, the ids of the fitting connections;
  - `checkout(repo): string | undefined`, a path from the known checkouts and repo lists.

  It returns **the same object** when nothing changes, and running it on its own result changes
  nothing. The effect that calls it depends on this to settle. On the first run (`a.project`
  undefined) it only records the project; it doesn't reopen cleared answers.

**Wiring in `NewPipeline`.**

- `useCall` keeps its old data when its arguments change or its command becomes null. Pass on the
  workspace only when `project.data.id` equals the chosen project's id. `project.show` returns the
  whole config, so `id` is there; add it to the call's type.
- Call `useNeeds()` here and pass the result to `SampleSetup`. It gains `loaded`, which is true once
  the connection and module lists have each answered or failed. Autofill waits for it: before the
  modules load, only GitHub counts as a code host, so an Azure DevOps connection would be missed and
  a GitHub one taken for the only one that fits.
- Call `project.repo-choices` here once, when the step is Set up and the cart asks for a repo or
  checkout, and pass the result down. Today each question calls it, and it goes to the network.
  Filling in a repo doesn't wait for it.
- Run `autofill` in an effect on Set up, whenever the answers, cart, project, workspace, connections
  or repo choices change: `setAnswers((a) => autofill(cart, a, ctx))`.
- **New from latest** still replaces the whole answers object. Its effect can run after the first
  autofill, so autofill must run again on the changed answers. Seeded values have no `filled` entry,
  so they count as the user's.

**`SampleSetup`.** `Question` loses its autofill effects, its `touched` ref and its own
`project.repo-choices` call. Its inputs only report edits.

## Edge cases

- **The only repo's connection is turned off, deleted or of the wrong type:** nothing is filled in
  from it. A lone fitting connection is still preselected and the repo stays empty.
- **The user picked a connection the project's only repo isn't on:** the repo stays empty.
- **The same repo on two connections:** that is two entries, so no connection is selected. Once the
  user picks one, the repo is filled in.
- **The project's boundary changes elsewhere while Set up is open:** filled answers are worked out
  again; the user's stay. Nothing is re-evaluated on **Review**.
- **The project fails to load:** it counts as having no repos.
- **A sample leaves the cart and comes back:** its answers and their state are still there and are
  re-evaluated on Set up.
- **The repo's access is lower than the sample needs:** it is still filled in. Adding the sample
  raises the access, and Review says so, as today.
- **A later page's repo question is shared by samples whose connections were answered differently on
  an earlier page:** filled in only if they agree on the repo.

Two existing checkout behaviours change on purpose. A typed or carried-over checkout is no longer
replaced by the known path when Set up is shown again. A filled-in checkout no longer stays behind
when the repo changes to one with no known path.

## Tests

In `test/sample-cart.test.ts`, on the pure functions:

1. One repo on the selected connection is filled in, and its checkout follows from the project's path;
   without one, from `ctx.checkout`.
2. No repos, or several on the connection: the repo stays empty.
3. Several repos in the project but one on the chosen connection: filled in. The only repo on
   another connection: not filled in.
4. No workspace: the repo stays empty and a lone connection is still selected. When the workspace
   arrives later, the repo is filled in.
5. Several fitting connections: the only repo selects its connection. It doesn't when that
   connection doesn't fit, or when the project has two repos.
6. **Ask the bot** (the real sample from `SAMPLES`): App A is filled in, App B is empty.
7. An existing answer without state (as seeded by New from latest) is kept, for repo and checkout.
8. A cleared repo stays empty on later runs. A replaced one is kept, and a filled checkout follows it
   or is emptied.
9. Project changed: a filled connection, repo and checkout are replaced, or emptied with no
   workspace. Typed answers stay. A cleared repo is filled in again.
10. Split: own answers are filled in; state is copied on split and dropped on join; a cleared repo
    stays cleared after a split.
11. Two samples sharing a repo question with different own connections: not filled in when they
    disagree.
12. Names that differ only in case count as one repo and match the checkout.
13. `autofill` returns the same object the second time, for each case above.

The wizard has no component tests, so check the wiring by hand (`plan.md`, step 5). `npm run e2e`
covers opening the wizard and Set up for a sample without a repo.

## Risks

- **The wrong repo filled in.** A user could miss it and set up a pipeline on it. The stale-project
  guard and the re-evaluation on a project change are the protection. Review shows the repo, and
  pipelines arrive stopped.
- **An effect that never settles.** The rule runs whenever answers change. Test 13 covers it.
- **Regressions in the connection and checkout autofills**, which move. Tests 1, 4, 5 and 8 cover the
  rule and step 5 of the plan the wiring.
- **The stated assumptions** (see `intent.md`) go a little beyond the issue. Selecting the connection
  is a separate branch of the rule and can be left out without changing the rest.
