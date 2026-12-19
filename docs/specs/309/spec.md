---
issue: 309
type: Bug
risk: low
files_touched:
  - src/core/requirements.ts
  - src/shared/requirements-script.ts
  - src/host/requirements-check.ts
  - src/cli/index.ts
  - src/core/sample-requirements.ts
  - src/renderer/pages/pipeline/Setup.tsx
  - test/requirements.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
---

# Spec for #309: Invalid label detected

## Goal

Setup should list only things that can be checked and created before a run. A label or issue-type
name that still holds an item field (`{{type}}`, `{{data.kind}}`) is filled in per item, so it is
not a requirement. Night Shift stops listing such names. That removes the `{{type}}` row the
*SDLC 1 Intent (triage)* sample shows today.

## Scope

- `requirementsOf` (`src/core/requirements.ts`) skips any label or issue-type name that matches
  `FIELD` (`/\{\{[^}]*\}\}/`), wherever it comes from: a trigger search's `label:`/`type:`, a schedule
  trigger's `list_issues` label, `add_labels`, `remove_label`, `create_issue` labels and type,
  `set_issue_type`, `labels contains '…'` rules and the `requirements` key. The skip goes at the top
  of the local `add()` helper, so all of these sources go through one check.
- The name-level `unresolved` marker is then never set, so it is removed:
  - the `unresolved?: string` field on `Needed` (`src/core/requirements.ts`) and on `RequirementRow`
    (`src/shared/requirements-script.ts`);
  - its copy in `expandRows`; the row status becomes `"unresolved"` only when the repo can't be told
    (`!n.repos?.length`), and `"unknown"` otherwise;
  - the `!r.unresolved` / `!x.unresolved` guards in `src/host/requirements-check.ts` (`canCreate`,
    `setupRequirements`), `src/cli/index.ts` (the `ns pipeline setup` to-do list) and
    `src/renderer/pages/pipeline/Setup.tsx` (`makeable`). Each guard already requires
    `status === "missing"` and a repo, so dropping it changes nothing;
  - `n.unresolved ||` in `src/core/sample-requirements.ts`. Keep the `FIELD` test there as a cheap
    guard, or drop it, since `requirementsOf` no longer returns such names.
  - In `Setup.tsx`, the `Status` tooltip for **Can't tell** is always "The repo isn't known ahead of
    time".
- The `RowStatus` value `"unresolved"` stays. It still means "Can't tell which repo", and the
  `pipeline.requirements` command summary, CLI `STATUS_TEXT` and Setup ordering keep it.
- Docs: `docs/USER-GUIDE.md` and one line in `docs/SPEC.md` (see Behaviour and design.md).

## Non-goals

- Declaring the issue types Bug and Feature in `samples/sdlc-intent.yaml` (option B). The issue
  only asks for the bad row to go. Neither the script nor **Create missing labels…** can create
  issue types, so a repo without them would get **Missing** rows it can't fix from Setup. B would
  also mean regenerating `src/core/samples.generated.ts` and
  `skills/night-shift-pipeline/reference/catalog.md`. It is left for the owner to ask for
  separately. The sample YAML and those generated files are not changed.
- Guessing the values an item field can take (for example reading the `enum` of the step that
  writes `type`).
- Changing how the repo is worked out, or the "Can't tell which repo" rows.
- Changing `docs/decisions/0266-pipeline-configuration-setup.md`. Decision records are history.
- The `{{type}}` in `test/graph-engine.test.ts` (a `create_issue` title, unrelated to Setup).

## Behaviour

- **SDLC 1 Intent (triage):** Setup lists the seven declared labels (the starting label,
  `stage:intent-ready`, `stage:spec-ready`, `stage:built`, `sdlc:running`, `sdlc:needs-you`,
  `sdlc:reset`) and no issue-type row. Before this change it also showed `{{type}}` (Kind
  "Issue type", Used by "Set the type", **? Can't tell**).
- **Any pipeline:** a step such as `add_labels` with `labels: ["{{data.kind}}", "built"]` gives one
  row, `built`. A `set_issue_type` with `type: "Bug"` still gives an "Issue type" row for `Bug`.
- A pipeline whose only code-host names hold item fields shows "This pipeline needs nothing set up
  on a code host." The canvas notice after Start or import doesn't mention them either.
- The same name with and without a field (`ready` and `{{x}}-ready`) is unaffected: `ready` is
  listed as before.
- `ns pipeline requirements <id>` no longer prints a "can't tell" line for such names. The script
  (`--script`) is unchanged, because it already skipped them (they were never `missing`).
- `pipeline.requirements` items no longer carry an `unresolved` field. No caller outside the files
  above reads it.
- Sample pages (Requirements on the New pipeline wizard) are unchanged, because
  `sampleRequirements` already left these names out.

## Edge cases

- A name that is only part template (`stage:{{data.stage}}`) is skipped too: `FIELD` matches
  anywhere in the name.
- Sample `${input}` placeholders are filled when the pipeline is made, so declared labels such as
  `${label}` are real names by the time `requirementsOf` runs. They are not affected. Inside
  `sampleRequirements` they are `__input_x__` markers, which don't match `FIELD`.
- A declared requirement (`requirements:` key) whose `label`/`issueType` holds `{{…}}` is skipped
  as well. It can never be checked, and skipping it matches the rule.
- An unclosed `{{type` doesn't match `FIELD` and is listed as a literal name, as it is today.
- `null` or empty `set_issue_type.type` is still skipped by `str()`.
- A templated `repo` keeps its current fallback (trigger repos, then project repos). That is a
  separate rule and is unchanged.

## Tests that prove it

In `test/requirements.test.ts`:

1. Replace "keeps a name with an item field as unresolved, and a templated repo falls back" with
   "leaves out a name with an item field, and a templated repo falls back": `add_labels` with
   `["{{data.kind}}"]` gives no row for `{{data.kind}}`, and `x` still has repos `["o/r"]`.
2. New: "leaves out an item-field issue type from set_issue_type and create_issue":
   `set_issue_type` with `type: "{{type}}"`, `create_issue` with `type: "{{data.type}}"` and
   `labels: ["{{data.kind}}", "keep"]` gives no issue-type rows. The only label is `keep`.
3. New: "leaves out item fields in searches, rules and the requirements key": a trigger search
   `label:"{{x}}"`, a rule `labels contains '{{y}}'` and a declared `{ label: "{{z}}" }` give no rows.
4. `checkRequirements` "marks present, missing and unresolved" → "marks present and missing, and
   leaves out item fields": `{{data.kind}}` isn't in `r.items`, and `have`/`ready`/`Bug` keep their
   statuses. New in the `requirementsOf` block: "a row with no repo to go on is still unresolved":
   `expandRows(requirementsOf(pipe({ steps: [act("add_labels", { ref: "{{ref}}", labels: ["a"] })] }), CONNS), CONNS)`
   gives one row with `repo: null` and `status: "unresolved"` (import `expandRows`).
5. `setupRequirements` "creates only labels still missing on GitHub" passes unchanged (it already
   has a `{{data.kind}}` step).
6. No separate sample test: `sampleRequirements` already dropped `{{…}}` names, so a test through
   it would pass before the fix. Tests 1, 2 and 4 cover the `set_issue_type` / `{{type}}` path the
   sample uses, through `requirementsOf` and `checkRequirements`.

Then `npm run typecheck` (catches any leftover reader of `unresolved`) and `npm test`, including
`test/user-guide.test.ts` and `test/doc-links.test.ts`.

## Risks

- **Low.** The change is a filter at one entry point plus removing a field that is then never set.
- A pipeline author loses the visible hint that a templated label exists. Mitigation: the guide
  says such names are left out and why.
- Removing `RequirementRow.unresolved` could break an unseen reader. `npm run typecheck` over both
  tsconfigs finds any reader in `src/`. The only non-TS mention is the `pipeline.requirements`
  summary string, which lists the status, not the field.
