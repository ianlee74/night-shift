# Night Shift: rules for working in this repo

## Keep the user guide up to date

`docs/USER-GUIDE.md` is the user guide. It is shown in the app under **Help**, printed by
`ns guide`, and given to the Assistant's AI with every question as its reference for how Night
Shift works. If it is out of date, Help is wrong and the Assistant gives wrong answers.

**Every change that adds, removes or changes anything a user can see or configure must update the
guide in the same change.** That includes:

- pages, tabs, buttons, fields and their labels (use the exact labels the UI shows);
- connector types, worker modules, providers, their settings and defaults;
- pipeline behaviour: stages, routing, retries, notices, claims, budgets, verify, models;
- templates, slash commands, Assistant skills, and `ns` commands;
- anything removed: take it out of the guide too.

Describe what the code does now; don't document planned features. Keep it plain and task-first,
and keep the pipeline chapter ("Configuring pipelines in depth") complete enough that the Assistant
can explain how to build a complex pipeline from it.

`test/user-guide.test.ts` fails when a built-in module, template, slash command, side-menu
section, stage, task kind or Settings tab is missing from the guide, or a link in it points at a
heading that doesn't exist. Fix the guide, not the test.

Related generated reference: `skills/night-shift-pipeline/reference/catalog.md` (module settings)
is regenerated with `npm run skill:catalog`; a test fails when it is stale.

Other docs to keep in step: `docs/SPEC.md` (how it works, for developers), `README.md`.
