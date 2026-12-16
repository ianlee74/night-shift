# 0296: Pipeline lists formatting updates (#296)

**What was built.** In the grouped pipeline list (`PipelineRows`, shared by Home and Pipelines), each project heading row (`tr.ov-group`) now reads as a section title. A new theme token `--group-band` is set in all three theme blocks of `styles.css`: `#303852` for dark, `#dce4fa` for light and follow-Windows light. In `home.css`, `.ov-rows .ov-group th` gets that band as its background, a 1px top border, a 3px accent edge on the left (`box-shadow: inset 3px 0 0 var(--accent)`), a 16px name (up from 13px; pipeline names are 14px) and 10px padding all round (it was `18px 10px 6px`). A scoped `.ov-rows .ov-group .proj-icon` rule makes the heading icon 24px with 11px initials, a 6px radius and an 8px right margin. The **No project** heading gets the same band and size. Both pipeline-list paragraphs in USER-GUIDE now describe the heading. `test/pipeline-group-heading.test.ts` checks the token count, the heading rule, the scoped icon rule and that the shared icon is still 16px.

**Decisions taken** (the issue's open questions got no answers, so these are assumed defaults):
- A dedicated token rather than reusing `--raised`. In dark, `--raised` (the row hover colour) is already slightly blue, so the band is kept at least 12 per RGB channel away from it and bluer.
- The accent left edge is a shape cue that hover never has, so a heading can't be mistaken for a hovered row. It is an inset shadow, so it adds no width and works with `border-collapse`.
- The icon size is scoped to the heading. The shared `.proj-icon` in `project-note.css` stays 16px, so other avatars don't change.
- CSS and docs only. `PipelineRows.tsx` and `project-avatar.tsx` are untouched, because the existing classes and `ov-group-*` test ids are enough. The "· N pipelines" count stays 12px and dim. Headings still have no hover effect and can't be clicked.

**Alternatives turned down:**
- Reusing `--raised` for the band, or telling heading and hover apart by colour alone.
- Enlarging `.proj-icon` globally.
- Sticky or collapsible headings, or making headings clickable.
- Changing the markup or the ungrouped view (one project chosen).

**Notes:** `npm run typecheck` passed. The last full `npm test` run had 1640 passed and 2 failed, both in the new test: its rule regex missed a rule that follows a comment. The regex was then changed to accept a preceding `*/`, but neither the new test nor the full suite was re-run, so the fix is unverified. The app wasn't run in either theme, so the colours weren't checked by eye.
