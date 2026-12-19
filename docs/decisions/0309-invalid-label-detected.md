# 0309: Invalid label detected (#309)

**What was built.** The pipeline **Setup…** dialog no longer lists a label or issue type whose name holds an item field (`{{type}}`, `{{data.kind}}`, `stage:{{data.stage}}`). This removes the `{{type}}` "Issue type" row (Used by "Set the type", **? Can't tell**) from *SDLC 1 Intent (triage)*, which now lists only its seven declared labels. The local `add()` helper in `requirementsOf` (`src/core/requirements.ts`) returns early when the name matches `FIELD`, so one check covers every source: trigger searches, `list_issues`, `add_labels`, `remove_label`, `create_issue` labels and type, `set_issue_type`, `labels contains` rules and the `requirements` key. The name-level `unresolved` field, now never set, was removed from `Needed` and `RequirementRow`, along with its readers in `expandRows`, `requirements-check.ts`, the `ns pipeline setup` CLI, `sample-requirements.ts` and `Setup.tsx`. The `"unresolved"` row status stays and now only means "Can't tell which repo". The **Can't tell** tooltip is always "The repo isn't known ahead of time". USER-GUIDE (Setup and "Requirements: what a pipeline needs set up") and SPEC were updated, with new and changed tests in `test/requirements.test.ts`.

**Decisions taken** (nobody answered the open questions, so the spec writer chose):
- Fix it for every pipeline, not only the sample. A `{{…}}` name is only known per item, so it can never be checked or created ahead of time. Filtering at the one entry point also fixes custom pipelines and `create_issue` types and labels.
- Leave such names out completely instead of showing them as **Can't tell**. To have the values checked, list them under the `requirements` key. The guide explains this.
- Match `FIELD` anywhere in the name, so part-templated names are skipped too. An unclosed `{{type` is still listed as a literal name. A templated `repo` keeps its fallback (trigger repos, then project repos).
- Remove the `unresolved` field rather than keeping it unused. Every guard that read it already required `status === "missing"` and a repo, so behaviour is unchanged. Typecheck finds any reader that was missed.

**Alternatives turned down:**
- Declaring Bug and Feature as required issue types in `samples/sdlc-intent.yaml` (option B). Neither the script nor **Create missing labels…** can create issue types, so a repo without them would get **Missing** rows it can't fix from Setup. It would also mean regenerating the bundled samples and the skill catalog. The owner can ask for it separately.
- Guessing the values a field takes (for example from the `enum` of the step that writes `type`).
- A separate sample test. `sampleRequirements` already dropped `{{…}}` names, so it would pass before the fix.
- Editing decision 0266: decision records are history.

**Notes:** after the build, `npm test` passed (1734 tests). `npm run typecheck` failed once on a test comparing against `"issueType"` instead of `"issue-type"`. That line was fixed, but typecheck and tests were not run again afterwards.
