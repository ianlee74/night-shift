---
issue: 327
type: Feature
risk: medium
files_touched:
  - src/sdk/index.ts
  - src/connectors/github.ts
  - src/connectors/azure-devops.ts
  - src/codehost/tools.ts
  - src/core/engine.ts
  - src/core/graph.ts
  - src/core/validate.ts
  - src/renderer/pages/pipeline/fields.ts
  - skills/night-shift-pipeline/reference/catalog.md
  - test/me-field.test.ts
  - test/fields.test.ts
  - test/rules-validate.test.ts
  - test/github/connector.test.ts
  - test/azure-devops/connector.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
  - docs/WRITING-MODULES.md
---

# Spec for #327: `{{me}}` field

## Goal

A pipeline can write `{{me}}` (in templates) or `me` (in rules) to mean the login the connection
is signed in as. `logins: ["{{me}}", "octocat"]` on a GitHub `assign` Action assigns the
connection's account and octocat. `data.assignees contains me` in a rule holds when the item is
assigned to that account. Nobody types a username into a shared pipeline.

## Scope

1. **Connector contract** (`src/sdk/index.ts`): `ConnectorImpl` gets an optional
   `whoami?(): Promise<string>`: "The login this connection is signed in as (a bot or app login
   when it signs in as an app). Used for the `{{me}}` field. Throws when it can't be read."
2. **GitHub** (`src/connectors/github.ts`): `whoami: () => viewer()`. `viewer()` already keeps the
   login's promise for the life of the instance and forgets it after a failure.
3. **Azure DevOps** (`src/connectors/azure-devops.ts`): `whoami` returns `(await viewer()).login`,
   and throws `Azure DevOps didn't say who the connector is signed in as` when that is empty.
4. **Engine** (`src/core/engine.ts`): resolves `me` before a step that reads it runs and makes it
   readable by `env()` (see Behaviour).
5. **Field lists:** `ITEM_FIELDS` in `src/core/graph.ts` gets `me: "text"` with a comment.
   `CORE_FIELDS` and `ALWAYS` in `src/renderer/pages/pipeline/fields.ts` get `me` with the hint
   "the login the connection is signed in as". **Insert field**, **Fields at this step** and the
   "nothing before it writes" warnings then treat it as known.
6. **Reserved name** (`src/core/validate.ts`): a step's or trigger's `writes` or `save` naming `me`
   is an error.
7. **Logins description** (`src/codehost/tools.ts`, `logins()`): "The people to {verb}, by login,
   e.g. octocat. `{{me}}` is the connection's own login. Leave empty for the connection's own
   login." Regenerate `catalog.md` with `npm run skill:catalog`.
8. **Docs:** `docs/USER-GUIDE.md` (Item fields, Templates), `docs/SPEC.md` (item fields and the
   `whoami` contract), `docs/WRITING-MODULES.md` (the optional `whoami`).

## Non-goals

- No per-connection form (`{{me.github}}`). `me` is one plain text value.
- No `me` in places with no item: a schedule trigger's **Input**, **Key** and **Item title**, and
  an AI trigger's prompt. Those are filled before there is an item, as today.
- `me` is not stored on the item. `itemFields()` is unchanged, so it isn't in the fields saved with
  a step run, in the "Item fields" block AI prompts get, or in what functions and scripts receive.
  A prompt that needs it writes `{{me}}`.
- No `whoami` for Slack or the folder connector. Using `{{me}}` with them is a clear error.
- No change to the `assign`/`unassign` fallback when **Logins** is empty.
- No change to how the connection signs in or which account it uses.

## Behaviour

### Which connection `me` belongs to

- **Action and Monitor steps that call a tool** (`step.connector` and `step.tool`, no
  `step.function`): `me` is the login of `step.connector`, in the step's **Input** and in its rules
  (`afterCall`).
- **Every other step and place:** `me` is the login of the item's own connection,
  `w.origin_connector`. That covers AI prompts, Decide questions and rules, **Reply text**, React
  to source's emoji, Write to the project log, Ask me questions and checklist, Wait's **Or until**,
  a git workspace's branch template, and built-in functions' inputs that are filled from templates
  (`open-prs`, `close-prs`, `cancel-items-for-ref`).

### Lookup and caching

- A new private `async loginOf(connector: string, pipeline: string): Promise<string>`:
  - gets `this.gateway.instance(connector, pipeline)`; a failure (no such connection, turned off,
    not allowed in this project) becomes
    `{{me}} needs the login of "<connector>", but <message>`;
  - throws `{{me}} isn't available for "<connector>": its connection can't say who it's signed in as`
    when the instance has no `whoami`;
  - calls `whoami()`. A failure or an empty login throws
    `Couldn't find out who "<connector>" is signed in as, for {{me}}: <message>`.
- Caching is the connector instance's: GitHub's and Azure DevOps' `viewer()` keep the login's
  promise, so the account is fetched once per instance, not once per use or per step. The gateway
  drops instances when a connection's settings change (`gateway.reset`), so a changed account is
  picked up. A failed lookup isn't kept, so the next run tries again.
- The engine keeps no cache of its own across steps. Each step that reads `me` asks the instance,
  which answers from its cached promise.

### Reading `me`

- A new private `readsMe(step)` is true when `me` is among: `readsOf(step).fields`, and the field
  references in the step's `checklist` and git workspace `branch` (the same texts the
  single-brace check in `validate.ts` scans). Both `{{me}}` and `{{ me }}` count, and so does a
  rule that names `me`.
- In `execute()`, before the `switch`: when `readsMe(step)` holds, `await this.loginOf(conn,
  w.pipeline)`, where `conn` is the connection chosen above. The result is kept for this step run
  in a private `Map<number, string>` keyed by branch id and removed when the step's promise
  settles. If `loginOf` throws, the step fails with that message through the normal failure path
  (`failed()`), so retries and the **error** output work as for any other failure.
- `env(w, extra)` takes an optional branch id (`env(w, extra, branchId?)`); call sites inside a
  step pass `b.id` where they have it. The fields it reads become
  `{ ...this.itemFields(w), ...extra, me }` when a login is kept for that branch, so `me` wins over
  anything with the same name.
  - Call sites that don't have the branch (`replyToSource`, `projectLog`, `askMe` and the others
    listed above) get it passed in. This is a mechanical change: each already receives `b` in
    `execute()` or can be given it.
- If a template or rule reads `me` and no login was kept (a text `readsMe` doesn't scan), `env`'s
  lookup throws `{{me}} couldn't be filled in here`, so the value is never silently empty.
- A value that is only `{{me}}` is a string, as any text field.

### Pipeline check

- `me` is a known field everywhere, so `{{me}}` never gets "nothing before it writes".
- A step whose `writes` or `save` has `me`:
  `"<step name>" writes {{me}}, which is built in: give the field another name.` (error).
- A trigger whose `writes` or `save` has `me`: the same message with the trigger's name.
- No check that the connection has a `whoami`: the type of an origin connection isn't always known
  when the pipeline is checked. Using `{{me}}` with Slack fails when the step runs, with the
  message above.

### Inspector

- **Insert field** and **Fields at this step** list `me` in the **Item** group with the hint "the
  login the connection is signed in as", sorted with the other item fields.
- A `{{me}}` in a text box gets no warning.

## Edge cases

- **Two connections in one pipeline** (a Slack item whose Action assigns on GitHub): the GitHub
  Action's `{{me}}` is the GitHub login. A **Reply text** `{{me}}` on the same item is Slack's
  origin connection, which has no `whoami`, so that step fails with the clear error.
- **GitHub App sign-in:** `me` is the app's bot login (e.g. `my-app[bot]`), the same login the
  `viewer` tool returns. Assigning it fails on GitHub, as the empty-**Logins** fallback does today.
- **A list with `{{me}}` and others:** `["{{me}}", "octocat"]` becomes `["the-login", "octocat"]`.
  `fillValue` fills each entry.
- **Azure DevOps assign** with `["{{me}}", "x"]`: the existing "one assignee" error, unchanged.
- **Rules:** `data.assignees contains me` and `data.author == me` compare against the login text.
  GitHub logins compare as the rule language compares strings (case-sensitive), as for any field.
- **A pipeline that already writes a field called `me`:** it now fails the pipeline check and must
  rename the field. This is the price of the reserved name.
- **Lookup fails** (token expired, network): the step fails with
  `Couldn't find out who "github" is signed in as, for {{me}}: …` and retries as configured.
- **A step that doesn't read `me`** makes no lookup and behaves exactly as today.
- **Items with no connection behind them** (made by hand or by a schedule with no connector):
  `{{me}}` outside a tool-calling Action fails with the "needs the login of" message.
- **Sub-pipelines:** they are flattened before running, so their steps behave the same.

## Tests that prove it

- `test/me-field.test.ts` (new), using the engine test setup `test/graph-engine.test.ts` uses, with
  a fake connector type whose instance has `whoami` (counting calls) and records tool inputs:
  - an Action with `input: { logins: ["{{me}}", "octocat"] }` calls the tool with
    `["bot-login", "octocat"]`;
  - a Decide rule step with `data.assignees contains me` takes its `then` output for an item whose
    `data.assignees` has the login, and `else` otherwise;
  - an AI Work prompt with `{{me}}` sends the login in the prompt (fake AI records the prompt);
  - **Reply text** `Done by {{me}}` replies with the login;
  - two steps reading `{{me}}` on the same item both get the login from the same connector
    instance (`gateway.instance` creates it once). That the account is fetched once is proved by
    the connector tests below, since the cache is `viewer()`'s;
  - an Action on connection B for an item from connection A fills `{{me}}` with B's login;
  - a fake connector without `whoami` fails the step with
    `{{me}} isn't available for "<id>"…`, and the item takes the **error** output when wired;
  - a `whoami` that rejects fails the step with `Couldn't find out who …`, and nothing is called;
  - a step that doesn't read `me` never calls `whoami`.
- `test/rules-validate.test.ts` (or `me-field.test.ts`): `checkPipeline` gives no
  "nothing before it writes" warning for `{{me}}` or a rule reading `me`, and gives the
  "which is built in" error for a step with `writes: { me: text }`, a step with `save: { me: … }`
  and a trigger with `save: { me: … }`.
- `test/fields.test.ts`: `fieldsBefore` offers `me` in the item group at every step; the existing
  parity test passes with `me` in `ITEM_FIELDS`.
- `test/github/connector.test.ts`: `whoami()` returns the viewer login and fetches it once for two
  calls. `test/azure-devops/connector.test.ts`: `whoami()` returns the login from connectionData,
  and throws when it is empty.
- `test/user-guide.test.ts`, `test/doc-links.test.ts` and the catalog freshness test pass.
- `npm run typecheck` and `npm test` pass.

## Risks

- **`env()` call sites:** `me` only works where the branch id reaches `env()`. A missed call site
  throws "couldn't be filled in here" instead of filling the value, which is loud, not silent, and
  the tests cover the main places (Action input and rules, Decide rules, prompts, reply text).
- **Reserved name breaks a pipeline** that already writes `me`. Unlikely; the error says how to fix it.
- **`readsMe` scanning:** if it misses a text, the step fails instead of looking up. Keep it built
  on `readsOf` plus the texts the single-brace check already scans, so it stays in step with the
  pipeline check.
- **App logins:** people may expect their own GitHub user when the connection signs in as an app.
  The guide says plainly that `me` is the connection's account.
- **SDK change:** `whoami` is optional, so third-party connectors keep working; they just can't
  offer `{{me}}` until they add it.
