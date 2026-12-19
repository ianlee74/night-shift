# Intent for #309: Invalid label detected

Agreed from the intent comment on the issue. Nobody answered its open questions, so the spec
writer chose the answers below (marked **Decided**).

## Summary

The **Setup** dialog for the *SDLC 1 Intent (triage)* sample lists a requirement named `{{type}}`.
That is a placeholder for each item's value, not a real label or issue type. Take it off the Setup
list.

## Type and rationale

Bug. Setup is meant to list things a person can create before running the pipeline. A row named
`{{type}}` can never be created or checked, and the owner reads it as an invalid label.

## Problem (reproduction and likely cause)

**Reproduce:** add the SDLC 1 Intent sample to a project with a GitHub repo and open the pipeline's
**Setup**. A row with Name `{{type}}`, Used by "Set the type" and Status **? Can't tell** shows up
next to the real labels.

**Cause:** step `set-type` in `samples/sdlc-intent.yaml` calls `set_issue_type` with
`type: "{{type}}"`, which the AI fills in for each item (Bug or Feature). `requirementsOf` in
`src/core/requirements.ts` (`case "set_issue_type"`) adds any non-empty `type` as an `issue-type`
requirement. Names holding `{{…}}` are only tagged `unresolved`, which gives them the "Can't tell"
status. They are not left out.

## Affected areas

- `src/core/requirements.ts` (`requirementsOf`, `add`, `expandRows`)
- `src/shared/requirements-script.ts`, `src/host/requirements-check.ts`, `src/cli/index.ts`,
  `src/core/sample-requirements.ts`, `src/renderer/pages/pipeline/Setup.tsx` (readers of `unresolved`)
- `docs/USER-GUIDE.md` (Setup section and "Requirements: what a pipeline needs set up")
- `test/requirements.test.ts`

## Acceptance

- Setup for SDLC 1 Intent shows no `{{type}}` row. The real labels (the starting label,
  `sdlc:running`, `stage:intent-ready`, `sdlc:needs-you` and the other declared ones) are still listed.
- Nothing named `{{…}}` is offered for creation or appears in the script. This is already true and
  stays true.
- The guide's Setup text no longer says that item-field names are listed as **Can't tell**.

## Open questions, answered

- *Leave item-field names out of Setup for every pipeline, or only fix this sample?*
  **Decided: every pipeline.** A name that holds `{{…}}` is never worked out as a requirement, in
  any pipeline. That also fixes the same row in custom pipelines, and in `create_issue` types and
  labels made from item fields.
- *Should the sample declare Bug and Feature as required issue types?*
  **Decided: no, not in this change.** The issue only asks for the row to go. Neither the script
  nor **Create missing labels…** can create issue types, so a repo without them would get
  **Missing** rows it can't fix from Setup. It would also mean regenerating the bundled samples and
  the skill catalog. The owner can ask for it separately.
- *Does anything else show up wrongly in Setup for the other SDLC samples?* None of the other SDLC
  samples passes an item field as a label or type name to a code-host step. The rule change above
  covers every pipeline either way.
