# Intent for #327: `{{me}}` field

Taken from the intent comment on the issue. Nobody answered its open questions, so the answers
below are the ones the assessment suggested, adopted for this spec.

## Summary

Add a built-in `{{me}}` field: the login of the account a connection is signed in as. Pipelines
can then name "the current user" without typing a username into actions (such as the GitHub
`assign` tool), rules or prompts.

## Type and rationale

Feature. Nothing is broken. This adds a new field to the template and rule language, so pipelines
can be shared and reused without editing a username.

## Problem or goal

Today a pipeline that has to name the signed-in user needs the username typed in, e.g.
`logins: [ianlee74]`. A sample or shared pipeline then has to be edited for each person, and it
breaks if the connection's account changes.

A partial version exists already. The GitHub and Azure DevOps `assign`/`unassign` tools use the
connector's own login when **Logins** is left empty (`a.logins?.length ? a.logins : [await viewer()]`).
That doesn't help when the list mixes me with other people. It also doesn't help in rules
(`data.assignees contains me`), prompts, reply text or other tools' inputs. Both connectors already
have a `viewer` lookup that returns the login, so the login is available. It just isn't offered as
a field.

## Affected areas

- `src/core/engine.ts`: `env()` and the places templates and rules are filled.
- `src/core/rules.ts`: `fillTemplate` / `fillValue` (unchanged; `me` comes in through the lookup).
- `src/sdk/index.ts`, `src/connectors/github.ts`, `src/connectors/azure-devops.ts`: a way to ask a
  connection for its login.
- `src/renderer/pages/pipeline/fields.ts` (behind **Insert field** / **Fields at this step**).
- `src/core/graph.ts`, `src/core/validate.ts`: the pipeline check's known fields.
- `docs/USER-GUIDE.md`, `docs/SPEC.md`, `docs/WRITING-MODULES.md`,
  `skills/night-shift-pipeline/reference/catalog.md`.

## Acceptance

- An Action with `logins: ["{{me}}"]`, or `["{{me}}", "octocat"]`, assigns the connection's
  signed-in login.
- `{{me}}` works in prompts, reply text and rules (`data.assignees contains me`).
- `{{me}}` appears in **Insert field** and the pipeline check doesn't flag it as unknown.
- The login is looked up once and cached, not fetched again for every use. If the lookup fails,
  the step fails with a clear error instead of leaving the value empty.
- The user guide documents the field.

## Answers to the open questions (adopted)

1. **Which identity, when a pipeline uses several connections?** In an Action or Monitor step that
   calls a tool on a connection, `{{me}}` in that step (its input and its rules) is that
   connection's login. Everywhere else (prompts, questions, reply text, Decide rules, Ask me, Wait)
   it is the login of the item's own connection, `connector`. A per-connection form such as
   `{{me.github}}` is left for later.
2. **The connection's account or the Night Shift owner?** The connection's signed-in account: the
   bot or app login when the connection signs in as a GitHub App. That is what the `viewer` tool
   and the `assign` fallback already return. The guide says so plainly.
3. **Name.** `me`, as a reserved built-in field. A step or trigger may not write or save a field
   called `me`; the pipeline check says so.
