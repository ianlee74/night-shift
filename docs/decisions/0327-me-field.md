# 0327: `{{me}}` field (#327)

**What was built.** A built-in field `me` (`{{me}}` in templates, `me` in rules): the login the connection is signed in as, so shared pipelines don't need a username typed in (e.g. `logins: ["{{me}}", "octocat"]` on an `assign` Action, or `data.assignees contains me`). `ConnectorImpl` gets an optional `whoami()`; GitHub returns `viewer()`, Azure DevOps returns the connectionData login and throws when it is empty. The engine's `loginOf()` asks the connection and fails the step with a clear message when the connection is missing, has no `whoami`, or the lookup fails or comes back empty. `readsMe(step)` (in `validate.ts`, built on `readsOf` plus checklist and git branch templates) decides whether a step needs the lookup at all. `me` is in `ITEM_FIELDS` and in the inspector's **Item** group, so it never gets "nothing before it writes". A step or trigger that writes or saves `me` is a pipeline-check error. The `assign`/`unassign` **Logins** help mentions `{{me}}`. USER-GUIDE, SPEC, WRITING-MODULES and the skill catalog were updated.

**Decisions taken** (open questions were unanswered; the assessment's defaults were adopted):
- Which connection: in an Action or Monitor that calls a tool, `me` is that tool's connection; everywhere else (prompts, Decide, Reply text, Ask me, Wait, git branch, built-in function inputs) it is the item's own connection.
- It is the connection's signed-in account, a bot login when it signs in as a GitHub App, matching the `viewer` tool and the empty-**Logins** fallback.
- `me` is reserved: writing it is an error rather than letting a step shadow it.
- No engine cache: the connector instance's `viewer()` keeps the login's promise, the gateway drops instances when settings change, and a failed lookup isn't kept, so the next run retries.
- `me` is not stored on the item: `itemFields()` is unchanged, so it isn't saved with step runs or passed to functions and scripts.
- A step that doesn't read `me` makes no lookup. A text `readsMe` missed throws "{{me}} couldn't be filled in here" instead of filling in nothing.
- Build departure: the login is kept per step run in an `AsyncLocalStorage` that `env()` reads, instead of the plan's branch-id map passed into `env()`. This avoids threading the branch id through about 20 call sites; parallel branches stay separate and the behaviour is the same.

**Alternatives turned down:**
- A per-connection form (`{{me.github}}`); the Night Shift owner's identity instead of the connection's.
- `whoami` for Slack and the folder connector; checking for `whoami` in the pipeline check (an origin connection's type isn't always known then).
- `me` in places with no item (schedule trigger Input/Key/Title, AI trigger prompt); changing the empty-**Logins** fallback.

**Notes:** the build couldn't run `npm ci`, so `npm run typecheck` and `npm test` were not run and the new tests (`test/me-field.test.ts` and cases in the rules-validate, fields, GitHub and Azure DevOps tests) are unverified. `catalog.md` was edited by hand, not regenerated with `npm run skill:catalog`.
