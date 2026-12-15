# Plan for #264: Always provide form input for tools

1. **Write the failing tests first.**
   - In `test/forms.test.ts`, add `describe("tool inputs")` (spec test 1). It imports the tool-list
     functions that step 3 exports.
   - Add `test/tool-input.test.ts` for the pure helpers (spec test 2).

   *Check:* `npx vitest run test/forms.test.ts test/tool-input.test.ts`. It fails, because the
   imports and helpers don't exist yet.

2. **Pure helpers.** In `src/shared/form.ts`, add `missingRequired`, `isOptional`, `keepKeys`,
   `choicesWithSaved` and `toolInputView`, each with a one-line doc comment.
   *Check:* `npx vitest run test/tool-input.test.ts` passes.

3. **Hoist the tool lists.** Move each fixed tool list out of its `connect` closure into an
   exported function. `connect` calls it, so nothing else changes.

   | File | Function | Notes |
   | --- | --- | --- |
   | `src/connectors/slack.ts` | `slackTools()` | Move `ch` and `ts` to module level with it. |
   | `src/connectors/discord.ts` | `discordTools()` | |
   | `src/connectors/email.ts` | `emailTools()` | |
   | `src/connectors/webhook.ts` | `webhookTools()` | |
   | `src/connectors/folder.ts` | `folderTools()` | |
   | `src/connectors/freshdesk.ts` | `freshdeskTools()` | Move `id` to module level with it. |
   | `src/connectors/web-search.ts` | `webSearchTools(domains)` | `connect` still returns `[]` for the native backend. |
   | `src/connectors/github.ts` | `githubTools` | Already a function: just export it. |

   *Check:* `npm run typecheck`. In `npx vitest run test/forms.test.ts`, the tool tests now run and
   fail only with "no description" (and maybe a "drawn as JSON" for `link_issues.to`).

4. **Describe every field.**
   - In `src/codehost/tools.ts`, add shared field helpers (`ref`, `repo`, `body`, `branch`) with
     descriptions and examples, and use them in every tool. Describe the rest one by one. Use
     `HostWords` so the text fits both GitHub and Azure DevOps.
   - Do the same in GitHub's own two tools and in each connector from step 3.
   - Fix `link_issues.to` if the test says it's drawn as JSON (spec Edge cases).
   - Give `repos`, `account_repos`, `viewer` and `co_author` `input: (z) => z.object({})`.
     Check `test/codehost*.test.ts` and the GitHub and Azure DevOps call paths still accept a call
     with no input.
   - Keep types, limits, names and defaults unchanged; only add `.describe()`, plus `.meta({ title })`
     where the auto label reads badly (e.g. `threadTs` → "Thread").

   *Check:*
   - `npx vitest run test/forms.test.ts`: the tool tests pass, and the catalog test fails.
   - `npm run skill:catalog`, then the catalog test passes.
   - Read the `catalog.md` diff: the new texts read well to an AI too.

5. **Shared `ToolInput`.**
   - Create `src/renderer/ToolInput.tsx` with `useTools` and `ToolInput` moved from
     `src/renderer/pages/pipeline/Inspector.tsx`:
     - drop `raw` and the **Edit as JSON** link;
     - add the `toolInputView` states with the spec's texts;
     - add the "* required" key and the `help` prop.
   - Import it in the Inspector. `ToolSelect` there keeps using `useTools` from the new file.
   - In `src/renderer/template.ts`, add the `"ask"` group to `FieldOffer` and have `groupLabel`
     return "The question". `FieldText` already heads rows by `groupLabel`, so it needs no change.
     The `Insert field…` picker loop in `ToolInput` must include `"ask"`.

   *Check:*
   - `npm run typecheck`.
   - `npm run dev`: an Action step's **Input** works as before, minus the per-input
     **Edit as JSON**.
   - A schedule trigger's **Input** still draws its form.

6. **Required and optional in forms.** In `src/renderer/components.tsx`:
   - `Field` gets `optional?: boolean` and renders the **optional** tag.
   - `SchemaField` passes `isOptional(...)` to every `Field` it draws, except the switch, check and
     group cases. `ListField`, `RowsField`, `PairsField` and the advanced `<details>` show the same
     tag in their `<legend>` or `<summary>`.
   - Its `select` case uses `choicesWithSaved`.
   - In `src/renderer/styles.css`, add `.field-opt`: small, dim, a little left margin, no caps.

   *Check:* `npm run dev`. A connector's settings form and an Action's **Input** show the tag on
   optional fields and ` *` on required ones.

7. **Also message me.** In `src/renderer/pages/settings/Owner.tsx`:
   - Remove `inputText` and the JSON parse.
   - Type the tools list with `input`, and list a saved tool that is missing (like `ToolSelect`).
   - On a connector change, reset the input to `{}`. On a tool change, apply `keepKeys`.
   - Render `ToolInput` with `type`, the `"ask"` field offers, `known` and the help text.
   - Disable Save with `missingRequired`, titled "Fill in <label>".
   - Update the file's header comment.

   *Check:* `npm run typecheck`, then the by-hand checks in spec test 3.

8. **Docs.**
   - Make the `docs/USER-GUIDE.md` changes listed in design.md.
   - In `docs/WRITING-MODULES.md`, at the tool definition section, add: give every tool input field
     a `.describe()` with an example. Say that the app draws a form from it and an AI reads it too.

   *Check:* `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.

9. **Whole check.** Run `npm run typecheck` and `npm test`, and fix anything that fails. Grep `src/`
   and `docs/` for "Input (JSON)" and for the per-input "Edit as JSON" wording. Neither should be
   left, except the whole-step **Edit as JSON**.
