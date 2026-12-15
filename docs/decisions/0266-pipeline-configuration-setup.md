# 0266: Pipeline configuration setup (#266)

**What was built.** A pipeline can say what it needs set up on its code host. `requirementsOf` (`src/core/requirements.ts`) infers labels and issue types from trigger searches (`label:`, `type:`), `add_labels`, `remove_label`, `create_issue`, `set_issue_type`, schedule `list_issues` and `labels contains '…'` rules, and merges an optional, schema-checked `requirements` key on `PipelineConfig` (connector, exactly one of `label`/`issueType`, `repo`, `color`, `description`; left out of the file when empty). `src/host/requirements-check.ts` backs the host commands `pipeline.requirements` (read: present/missing/unknown/unresolved, at most 4 reads at once, `canCreate`) and `pipeline.setup` (write: re-checks, then creates still-missing GitHub labels). `requirementsScript` (`src/shared/requirements-script.ts`) writes quoted `gh label create` lines for Bash or PowerShell and comments for what it can't create. New `create_label` write tool (GitHub; Azure DevOps throws). CLI: `ns pipeline requirements <id> [--script …]`, `ns pipeline setup <id> [--yes]`. UI: **Setup…** dialog (`Setup.tsx`) with table, Script, Copy and a confirmed **Create missing labels…**; a notice after Start and after a sample import; a "Labels on the repo" sample chip. `issue-to-pr.yaml` declares its label. Guide, GITHUB, AZURE-DEVOPS, SPEC and catalog updated.

**Decisions taken** (the intent's open questions went unanswered; these are the spec's assumptions):
- Both inferred and declared requirements; declared color and description win on merge.
- Scope is labels and issue/work item types only; branches, permissions and channels are later.
- The check warns and never blocks Start, Save or import; it runs on demand, after Start and after an import.
- Names holding an item field (`{data.kind}`) are **Can't tell**, never guessed, checked or created; `-label:x` still counts as required.
- A failed read gives `unknown`, never an error; the command throws only for a bad id or config.
- Night Shift creates labels through the connection after confirmation (UI dialog, CLI y/N), not by running the script; the commands also take a draft `config` so unsaved changes can be checked.
- Live-check logic sits in its own host module so tests use a fake gateway; script code is in `src/shared/` because the web build can't import `core/graph.ts`.
- Script safety: single quotes with per-shell escaping, control-character and leading-`-` names left out, PowerShell curly quotes doubled.

**Alternatives turned down:**
- Creating issue types, work item types or Azure DevOps tags: org/process settings, and ADO makes tags on first use, so they're reported only.
- Running the `gh` script for the user: the connection already has write access and avoids shelling out.
- Updating existing labels' color or description (`--force`): could clobber the owner's choices.
- Blocking Start on missing labels: a missing label is a warning, not a failure.
- Reading ADO `wiql` text or free-form rules for labels: too loose; the `requirements` key is the escape hatch.

**Notes:** typecheck was clean; the full suite had one samples failure, fixed, after which only the samples, user-guide and doc-links tests were re-run. The UI and `ns` commands were not tried by hand.
