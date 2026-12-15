# 0264: Always provide form input for tools (#264)

**What was built.** Tool input is a form everywhere the app asks for it. `ToolInput` and `useTools` moved from the pipeline Inspector into `src/renderer/ToolInput.tsx`, used by Action, Monitor and schedule-trigger **Input** and by Settings → App → **Also message me** (`Owner.tsx`), which lost its **Input (JSON)** textarea. The form's states: loading, error, saved tool no longer listed (input kept), "This tool takes no input", fields with a "* required" key, and a JSON box (with **Insert field…**) only for a tool that doesn't describe its input. `SchemaForm` tags non-required fields **optional** and lists a saved select value outside its choices as "(saved)". Also message me edits `notify.input` as an object, offers `{question}`, `{title}`, `{id}`, `{pipeline}`, `{url}` under **The question**, resets input on connector change, keeps only matching keys on tool change, and disables **Save** ("Fill in <label>") while a required field is empty. The decisions live in pure helpers in `src/shared/form.ts` (`toolInputView`, `isOptional`, `choicesWithSaved`, `keepKeys`, `missingRequired`), tested in `test/tool-input.test.ts`. Every built-in tool field now has a `.describe()` with an example; tool lists were hoisted into exported functions (`slackTools`, `githubTools`, …) so `test/forms.test.ts` can check every tool has a fully described, non-JSON input. USER-GUIDE gained "Forms, not JSON"; WRITING-MODULES asks for `.describe()` on every field.

**Decisions taken** (the intent's open questions went unanswered; these are the spec's assumptions):
- "All instances" means every place you give a **tool's input**; module settings and trigger queries already draw forms for built-ins.
- The per-input **Edit as JSON** link is removed; the whole-step **Edit as JSON** (and a schedule trigger's **File** tab) is the power-user route.
- A test requires every built-in tool field to be described and drawn as a real field, matching the existing rule for module settings.
- The four no-input code-host tools (`repos`, `account_repos`, `viewer`, `co_author`) got `input: z.object({})` so they say "takes no input" rather than showing JSON.
- `link_issues.to` keeps its `z.preprocess` but gets `.meta({ type: "array", items })` so it draws as a list.
- `ToolInput` is keyed by connector so a new connection never shows the previous one's tool list.

**Alternatives turned down:**
- Keeping a per-input JSON escape hatch: defeats the one-rule UI; the step-level editor covers advanced edits.
- Prefilling notify input: the help text shows an example instead.
- Adding `toolList` to more connectors: the test calls the exported tool functions directly.
- Validating values beyond required fields: Zod still validates when the tool runs.
- Describing MCP tools: their schemas come from the server; they get a form, help only if the server gives it.

**Notes:** typecheck and the full test suite passed; the UI was not checked by hand in `npm run dev`.
