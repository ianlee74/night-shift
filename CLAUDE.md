# Night Shift: rules for working in this repo

## Keep the user guide up to date

`docs/USER-GUIDE.md` is the user guide. It is shown in the app under **Help**, printed by
`ns guide`, and given to the Assistant's AI with every question as its reference for how Night
Shift works. If it is out of date, Help is wrong and the Assistant gives wrong answers.

**Every change that adds, removes or changes anything a user can see or configure must update the
guide in the same change.** That includes:

- pages, tabs, buttons, fields and their labels (use the exact labels the UI shows);
- connector types, built-in functions (`reply-to-source`, `git-push`), providers, their settings
  and defaults;
- pipeline behaviour: triggers, step kinds and their outputs, lines and branches, item fields and
  rules, stages, retries and restarts, Ask me, echo guard, git workspaces, sandboxed functions,
  budgets, models;
- example pipelines, slash commands, Assistant skills, and `ns` commands;
- anything removed: take it out of the guide too.

Describe what the code does now; don't document planned features. Keep it plain and task-first,
and keep the pipeline chapter ("Configuring pipelines in depth") complete enough that the Assistant
can explain how to build a complex pipeline from it.

The website's Guide is generated from `docs/USER-GUIDE.md` (`scripts/site/`), so there is no second
copy. Changes to the Home copy go in `site/content/home.ts`.

`test/user-guide.test.ts` fails when a built-in connector or provider, example pipeline, slash
command, Assistant skill, side-menu section, stage, task kind or Settings tab is missing from the
guide, or a link in it points at a
heading that doesn't exist. Fix the guide, not the test.

Related generated reference: `skills/night-shift-pipeline/reference/catalog.md` (module settings)
is regenerated with `npm run skill:catalog`; a test fails when it is stale.

**Samples have their own documentation** (`samples/docs/<id>.md`, shown in the app and on the website; see
`samples/README.md`). Any change to a sample pipeline updates its documentation in the same change. For the
SDLC set that is `samples/docs/sdlc.md` and the process drawing, `src/shared/sdlc-diagram.ts`;
`test/sample-docs.test.ts` catches steps and labels the drawing misses, but not wording that has gone stale.

Other docs to keep in step: `docs/SPEC.md` (how it works, for developers),
`docs/STEP-STANDARD.md` (the rules every pipeline step meets),
`docs/PIPELINE-GRAPHS.md` (the graph design), `docs/GITHUB.md`, `docs/WRITING-MODULES.md`,
`docs/ARCHITECTURE.md` (the one-page overview), `docs/tutorials/first-connector.md` (built on
`docs/examples/notes-demo`), `docs/RELEASING.md`, `CONTRIBUTING.md` and `README.md` (the front
door: what it is, install, links).

`docs/QUICKSTART.md` is the first-result walkthrough for people who aren't developers. Change it
with any change to Install, First run or the Folder summarizer sample (`samples/folder-summarizer.yaml`).

`test/doc-links.test.ts` fails when a relative link between docs, or a `#anchor` in one, points at
something that doesn't exist.

## Pipeline steps follow the step standard

[docs/STEP-STANDARD.md](docs/STEP-STANDARD.md) holds the rules every pipeline step must meet: retries,
outages, never writing twice, time limits, restarts, stopping, Joins, errors, undo. **Read it before
you add or change a step kind, a built-in function, a connector's write tool, or how the engine runs
steps**, and check the change against each rule.

- How a kind or function behaves is declared in `src/core/step-contract.ts`, which the engine reads.
  Add or change its row there and in the standard's tables in the same change.
- Report a step's failure with the marks in `src/core/step-errors.ts` (`cant` for what no retry can fix).
- A change that breaks a rule on purpose changes the rule too, and says why. A gap you find and don't
  fix goes under **Known gaps**.

`test/step-standard.test.ts` fails when the standard and the code disagree, and
`test/join-failure.test.ts` and `test/lost-answers.test.ts` run the rules on an engine. Fix the step, not the test.

## Typecheck before you push

`npm test` runs vitest, which strips types without checking them, so a change can pass every test
and still fail CI. CI runs `npm run typecheck` (both `tsconfig.node.json` and `tsconfig.web.json`)
before the tests. **Run `npm run typecheck` and `npm test` before every commit you push, and fix
any type errors first.** Common errors: a relative import without its `.js` extension, a call that
doesn't match an SDK signature, and a test object missing a required field.
