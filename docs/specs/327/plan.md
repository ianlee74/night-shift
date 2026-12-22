# Plan for #327: `{{me}}` field

Build in this order. Run `npm run typecheck` and `npm test` before the commit.

1. **Connector contract.** Add optional `whoami?(): Promise<string>` with its doc comment to
   `ConnectorImpl` in `src/sdk/index.ts`.
   Check: `npm run typecheck`.

2. **GitHub and Azure DevOps.** In `src/connectors/github.ts` add `whoami: () => viewer()` to
   `impl`. In `src/connectors/azure-devops.ts` add `whoami` returning `(await viewer()).login`,
   throwing `Azure DevOps didn't say who the connector is signed in as` when it is empty.
   Check: new cases in `test/github/connector.test.ts` (login returned; one fetch for two calls) and
   `test/azure-devops/connector.test.ts` (login returned; empty login throws).

3. **Known and reserved field.** Add `me: "text"` to `ITEM_FIELDS` in `src/core/graph.ts` with the
   comment "The login the connection is signed in as; filled in when a step runs, not stored."
   In `src/core/validate.ts` `checkPipeline`, add the error
   `"<name>" writes {{me}}, which is built in: give the field another name.` for any step or
   trigger whose `writes` or `save` has `me`. Export a small `readsMe(step)` helper from
   `validate.ts` built on `readsOf(step).fields` plus `templateRefs` of `checklist` entries and a
   git workspace's `branch`.
   Check: tests in `test/rules-validate.test.ts` (no warning for `{{me}}` or rule `me`; the error
   for steps and triggers that write or save `me`).

4. **Inspector field lists.** In `src/renderer/pages/pipeline/fields.ts`, add
   `me: "the login the connection is signed in as"` to `CORE_FIELDS` and `"me"` to `ALWAYS`.
   Check: `test/fields.test.ts` gets a case that `fieldsBefore` offers `me` in group `item`; the
   parity test still passes.

5. **Engine.** In `src/core/engine.ts`:
   - add `private async loginOf(connector, pipeline)` with the three error messages from the spec;
   - add `private meOf = new Map<number, string>()` (branch id → login);
   - in `execute()`, when `readsMe(step)`, pick the connection (`step.connector` for an Action or
     Monitor with a connector and tool and no function, else `w.origin_connector`), await
     `loginOf`, and set `meOf` for `b.id`; delete it in a `finally` around the `switch`;
   - give `env()` an optional `branchId` argument; when `meOf` has it, add `me`; when a lookup of
     `me` happens with nothing kept, throw `{{me}} couldn't be filled in here`;
   - pass `b.id` into `env()` from every step path: `decision`, `textBuild`, `agentBuild` (prompt
     and git branch template), `action`, `afterCall`, `monitor`, `askMe`, `wait`, `replyToSource`,
     `reactToSource`, `projectLog`, `cancelForRef`, `openItemPrs`, `closeItemPrs`, `markBlocked`.
     Thread `b` (or its id) through where a helper doesn't already take it.
   Check: new `test/me-field.test.ts` with the cases listed in the spec (Action input list, Action
   on another connection, Decide rule, AI prompt, Reply text, missing `whoami`, failing `whoami`,
   no lookup when unused, error output taken).

6. **Logins description.** In `src/codehost/tools.ts` `logins()`, change the description to
   "The people to {verb}, by login, e.g. octocat. `{{me}}` is the connection's own login. Leave
   empty for the connection's own login." Run `npm run skill:catalog` to regenerate
   `skills/night-shift-pipeline/reference/catalog.md`.
   Check: the catalog freshness test passes.

7. **Docs.**
   - `docs/USER-GUIDE.md`, **Item fields**: add `me` to **Always there** and a bullet "**`me`:**
     the login the connection is signed in as…" (which connection, the app/bot note, the clear
     error, looked up once, not stored on the item, reserved). In **Templates**, an example
     `logins: ["{{me}}", "octocat"]` and the rule `data.assignees contains me`.
   - `docs/SPEC.md`: the item fields list and the `whoami` connector method.
   - `docs/WRITING-MODULES.md`: the optional `whoami` and what it is used for.
   Check: `test/user-guide.test.ts` and `test/doc-links.test.ts` pass.

8. **Finish.** `npm run typecheck` and `npm test`; commit.
