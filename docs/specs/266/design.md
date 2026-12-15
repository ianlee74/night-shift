# Design for #266: Pipeline configuration setup

## Canvas bar

A new button, **Setup…**, sits before **Versions…** (Test item… · AI Analysis · **Setup…** ·
Versions… · File… · Delete…). Its tooltip is: "What this pipeline needs set up on its code host
(labels, issue types), and whether it's there".

## Setup dialog: "<pipeline>: setup"

The header line reads "Labels and types this pipeline needs on its code host." When the canvas has
unsaved changes, the line below it reads "Checking your unsaved changes."

### Table

The table has these columns:

| Column | Shows |
| --- | --- |
| **Kind** | Label, Tag (Azure DevOps), Issue type or Work item type |
| **Name** | The name, as a label chip with its declared color when it has one |
| **Where** | The connection's name and `owner/repo`, or "Can't tell which repo" |
| **Used by** | The trigger and step names, comma-separated, plus "Pipeline file" for declared ones |
| **Status** | See the table below |

The **Status** column shows one of these:

| Status | When |
| --- | --- |
| ✓ **There** | The connection has it |
| ✗ **Missing** | The connection doesn't have it |
| **Missing (made on first use)** | An Azure DevOps tag that doesn't exist yet. Shown muted, with no ✗ |
| ? **Couldn't check** | The read failed. The tooltip gives the error, for example "The connection is off" or "GitHub 404" |
| ? **Can't tell** | The name or repo comes from an item field. The tooltip says "Worked out from each item ({data.kind}), so it can't be checked ahead of time" |

Missing rows come first, then Couldn't check, then Can't tell, then There.

### States

- **Checking…**: a spinner in place of the table while `pipeline.requirements` runs.
- **Nothing needed**: "This pipeline needs nothing set up on a code host." The script section is
  hidden.
- **All there**: a ✓ banner, "Everything this pipeline needs is there." The script section is
  hidden.
- **Some missing**: the table, then the script section.

### Script section

The script section has:

- a heading, **Script**;
- a **Shell** choice: **Bash** / **PowerShell**. It defaults to PowerShell on Windows and Bash
  elsewhere;
- a read-only code box with the script, and a **Copy** button that shows "Copied" for 2 seconds;
- a hint: "Needs the GitHub CLI (`gh`), signed in to an account that can write to the repo."

### Buttons

The buttons are **Check again**, **Create missing labels…** and **Close**.

**Create missing labels…** shows only when `canCreate` is true. It opens a confirm dialog with the
title **Create labels?** and the body "Night Shift will create these labels with the <connection>
connection:". The body is followed by a list of `name` on `owner/repo`. The dialog's buttons are
**Create** and **Cancel**.

After **Create**, each row updates:

- ✓ **Created**;
- ✓ **There** (it already existed);
- ✗ **Couldn't create**, with the error as a tooltip. For a 403 or 404 the tooltip reads "This
  connection can't create labels on owner/repo; use the script instead."

The check then runs again by itself.

## Notice after Start and after a sample import

When anything is ✗ Missing (made-on-first-use tags don't count), a single-line notice appears under
the canvas bar, with a warning icon:

"This pipeline needs 2 labels that owner/repo doesn't have. **Setup…** · Dismiss"

- With more than one repo, it reads "…that its repos don't have."
- Issue types are counted too ("1 label and 1 issue type").
- **Setup…** opens the dialog, and **Dismiss** hides the notice until the next Start.
- If the check fails, nothing is shown.

## Sample picker

A sample whose pipeline infers or declares labels gets one more need chip, "Labels on the repo".
It has no mark (`met: null`), because the repo isn't known until you answer.

## Changes to docs/USER-GUIDE.md

- **Pipelines → the pipeline page**: add **Setup…** to the canvas bar list, and add a new
  `#### Setup` section next to `#### Check now`, `#### Test item` and `#### File`. It covers the
  dialog, the statuses, Script, Shell, Copy, **Create missing labels…** with its confirmation, and
  the notice after Start and after an import.
- **Configuring pipelines in depth**: add a new section, `### Requirements: what a pipeline needs set
  up`. It covers:
  - the inference table: trigger `label:` and `type:`, `add_labels`, `remove_label`,
    `create_issue`, `set_issue_type`, the `labels contains '…'` rules, and schedule `list_issues`;
  - how repos are chosen;
  - Can't tell;
  - the `requirements` key, with a YAML example (`connector`, `label` or `issueType`, `repo`,
    `color`, `description`);
  - what can and can't be created: GitHub labels yes; issue types, work item types and Azure DevOps
    tags no;
  - the 500-label read limit.
- **The pipeline file**: list `requirements` among the keys.
- **Code hosts: GitHub and Azure DevOps**: add `create_label` to the GitHub write tools.
- **`ns` commands**: add `ns pipeline requirements <id> [--script bash|powershell]` and
  `ns pipeline setup <id> [--yes]`.
- **Recipes → Issue to pull request**: one line saying that **Setup…** creates the starting label.
