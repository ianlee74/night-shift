---
issue: 266
type: Feature
risk: medium
files_touched:
  - src/core/requirements.ts
  - src/core/graph.ts
  - src/core/samples.ts
  - src/codehost/tools.ts
  - src/github/client.ts
  - src/connectors/github.ts
  - src/connectors/azure-devops.ts
  - src/host/engine-commands.ts
  - src/host/commands.ts
  - src/renderer/pages/Pipelines.tsx
  - src/renderer/pages/pipeline/Setup.tsx
  - src/renderer/pages/pipeline/SamplePicker.tsx
  - src/renderer/pages/pipeline/NewPipeline.tsx
  - src/renderer/pages/pipeline/pipeline.css
  - samples/issue-to-pr.yaml
  - samples/README.md
  - src/core/samples.generated.ts
  - test/requirements.test.ts
  - test/requirements-script.test.ts
  - test/github/create-label.test.ts
  - test/forms.test.ts
  - skills/night-shift-pipeline/reference/catalog.md
  - docs/USER-GUIDE.md
  - docs/GITHUB.md
  - docs/AZURE-DEVOPS.md
  - docs/SPEC.md
---

# Spec for #266: Pipeline configuration setup

## Goal

Every pipeline can tell you what it needs to find already set up on its code host: labels, plus
GitHub issue types or Azure DevOps work item types. Night Shift works the list out from the pipeline
itself, and you can add to it in the file. On the pipeline's page, **Setup…** checks the list
against the connection, marks what is missing, gives a script that creates the missing labels, and
offers **Create missing labels…** when the connection can write. The check also runs, as a warning
that never blocks, after Start and after a sample is imported.

## Scope

- **Inference** (pure, no network): a new `src/core/requirements.ts` with
  `requirementsOf(p: PipelineConfig, connectors)`. It returns a list of
  `{ kind: "label" | "issue-type", name, connector, repos: string[] | null, color?, description?,
  usedBy: string[], declared: boolean, unresolved?: string }`.
- **Declared requirements**: an optional `requirements` key on `PipelineConfig`, a list of
  `{ connector, label?, issueType?, repo?, color?, description? }` (exactly one of `label` and
  `issueType`).
- **Live check**: a host command `pipeline.requirements` (`access: "read"`). It takes `{ id }` or
  `{ config }` and gives back each requirement with a status: `present`, `missing`, `unknown` (the
  connection couldn't be read) or `unresolved` (the name holds an item field).
- **Script**: `requirementsScript(list, shell: "bash" | "powershell")` in `requirements.ts`. It
  writes one `gh label create` per missing GitHub label, and comment lines for everything the script
  can't create.
- **Create**: a new code host tool `create_label` (`access: "write"`; GitHub only). Also a host
  command `pipeline.setup` (`access: "write"`) that creates the given missing labels through
  `callAsOwner(…, "create_label", …)`.
- **UI**: a **Setup…** button and dialog on the pipeline page; a non-blocking notice after Start and
  after a sample import; a "Labels on the repo" chip in the sample picker.
- **CLI**: `ns pipeline requirements <id> [--script bash|powershell]` and `ns pipeline setup <id>`
  (which asks y/N unless given `--yes`).
- **Samples**: `issue-to-pr.yaml` declares its starting label with a color and description, as the
  worked example. `samples/README.md` documents `requirements`.
- **Docs**: the user guide (pipeline page and pipeline chapter), `GITHUB.md`, `AZURE-DEVOPS.md` and
  `SPEC.md`.

## Non-goals

- Branches, repo permissions, Slack channels, folders and webhooks as requirements.
- Creating GitHub issue types (an organization setting) or Azure DevOps work item types (process
  customization). These are only reported.
- Creating Azure DevOps tags. Azure DevOps makes a tag the first time it is put on a work item, and
  its REST API has no "create tag" call. Missing tags show as **Missing (made on first use)**, not as
  an error.
- Blocking Start, Save or import because of a missing requirement.
- Reading Azure DevOps `wiql` free text for tags. Only the `search` string is read.
- Changing labels that already exist (color or description). There is no `--force`.
- Running a script for the user. Night Shift creates the labels through the connection, not through
  `gh`.

## Behaviour

### What is inferred

Every source below adds a requirement on the connection named. Comparison is case-insensitive, and
duplicates merge, collecting their `usedBy`. Disabled steps and triggers still count, because they
can be turned on again.

| Source | Requirement | Repos |
| --- | --- | --- |
| GitHub/Azure DevOps connector trigger `query.search`: each `label:` qualifier, negated or not; `label:a,b` gives `a` and `b`; quoted names are unquoted | label | the search's `repo:` qualifiers (`reposIn`); none → the trigger's connection's project repos |
| Trigger search `type:` qualifier (not `type:any`, `type:issue` or `type:pr`) | issue-type | as above |
| Action/Monitor step `tool: add_labels`, `input.labels[]` | label | see "Which repos" |
| `tool: remove_label`, `input.label` | label | see "Which repos" |
| `tool: create_issue`, `input.labels[]` and `input.type`; `tool: set_issue_type`, `input.type` (when not null) | label / issue-type | `input.repo` if it has no `{field}`, else see "Which repos" |
| Schedule trigger `tool: list_issues` with `input.label` | label | `input.repo`, else the project's repos |
| A rule (decision rules, action rules, trigger `filter`) of the form `labels contains '<x>'` or `data.labels contains '<x>'`, either quote style | label | the repos of the pipeline's code-host triggers; none → `repos: null` (Can't tell) |
| `requirements[]` in the file | as written | `repo`, else the connection's project repos |

**Which repos** (tool steps): a step's `ref` usually comes from the item, so its repo can't be read
from the step. It takes the repos of the pipeline's triggers on the same connection. If there are
none, it takes the connection's project repos (the `repos` tool, read in the live check). If that is
empty too, it takes `repos: null`, shown as **Can't tell which repo**.

**Unresolved names:** a name that still holds `{…}` (an item field such as `{data.kind}`) is kept
with `unresolved` set to the name. It is shown as **Can't tell**, and it is never checked or
created. A sample's `${input}` placeholders are already filled in when the sample is imported, so
they never get this far.

**Declared** requirements add a `color` (six hex digits, no `#`) and a `description` (up to 100
characters, GitHub's limit). If the same name is also inferred, the two merge and `declared: true`
wins for color and description.

### The live check (`pipeline.requirements`)

- For each (connection, repo) pair it calls `list_labels` once and, where issue types are needed,
  `list_issue_types` once, with `callAsOwner`, and with at most 4 calls running at once.
- Status: `present` when the name is found, case-insensitive. Otherwise `missing`. A failed read (no
  access, offline, a 404 on the repo) gives `unknown` with the error message. `unresolved` names and
  `repos: null` are not read.
- Azure DevOps labels (tags) that are missing are `missing` with `madeOnUse: true`.
- The command never throws for a failed read. It throws only for an unknown pipeline id or an
  invalid config.
- The result is `{ items: [...], canCreate: boolean }`. `canCreate` is true when at least one missing
  label is on a GitHub connection.

### The script

- **Bash:** one line per missing GitHub label:
  `gh label create 'name' --repo 'owner/repo' --color 'ededed' --description 'text'`. Values are in
  single quotes, with `'` written as `'\''`.
- **PowerShell:** the same command with single quotes, with `'` written as `''`.
- `--color` and `--description` appear only when declared.
- Names containing a control character or a newline are left out of the script, with a comment
  saying why. GitHub rejects them anyway.
- Lines for things the script can't create are comments (`# … ` in both shells), for example:
  - `# Issue type "Bug" is missing on owner/repo: add it in the organization's settings.`
  - `# Tag "ready" is made the first time it is put on a work item.`
- With nothing missing, the script is a single comment: `# Nothing to set up.`

### Creating (`create_label`, `pipeline.setup`)

- **`create_label`** on GitHub: input `{ repo, name, color?, description? }`. It calls
  `POST /repos/{repo}/labels`. A 422 "already_exists" counts as success (`{ created: false }`).
  Without a color it uses `ededed`, which is GitHub's default.
- **`pipeline.setup`**: input `{ id, labels?: {connector, repo, name}[] }`. It runs the live check
  again, then creates only labels that are still `missing` on a GitHub connection, and only those
  listed in `labels` if that is given. It returns, per label, `created`, `exists` or `failed: <msg>`.
  A 403 or 404 is reported as "This connection can't create labels on owner/repo; use the script
  instead."
- **Confirmation:**
  - In the UI, a confirm dialog lists each label and repo before the command is sent.
  - In the CLI, `ns pipeline setup` asks y/N unless given `--yes`.
  - The command is `access: "write"`, so the Assistant's read-only command access can't call it.
- These calls are logged like other owner calls (no work item).

### When the check runs

- **On demand:** the **Setup…** dialog runs the check when it opens, and again on **Check again**.
- **After Start:** when a pipeline is started from its page, the renderer calls
  `pipeline.requirements` once Start has succeeded. If anything is `missing` (not `madeOnUse`), it
  shows a notice under the canvas bar: "This pipeline needs 2 labels that owner/repo doesn't have.
  Setup…". A failed check shows nothing. Start is never delayed or undone.
- **After a sample import:** the same notice appears on the new pipeline's page.

## Edge cases

- A pipeline with no code-host connection: the dialog says "This pipeline needs nothing set up on a
  code host." **Setup…** stays enabled.
- A connection that has been removed or disabled: its requirements are `unknown` ("The connection
  is off").
- `label:"needs review"`: the requirement is `needs review`.
- `-label:wip`: `wip` is required. A pipeline usually excludes a label because it puts that label on.
- A `repo:` qualifier holding `{…}`: that repo is unresolved.
- An `org:`/`user:` scoped search with no `repo:` falls back to the project's repos.
- Unsaved changes: the dialog checks the draft (`{ config }`), and says "Checking your unsaved
  changes". **Create missing labels…** works from the draft's list too, because labels don't depend
  on saving.
- The same label is needed on two repos: two rows, and two script lines.
- GitHub's label list is paged. `list_labels` already reads up to 5 pages (500 labels). If a repo has
  more, a label beyond that shows as `missing`, and creating it returns `exists`. This is acceptable
  and is noted in the guide.
- Older Night Shift builds reject a file that has a `requirements` key, because `PipelineConfig` is
  strict. Export leaves the key out when the list is empty.

## Tests

1. **`test/requirements.test.ts`** (pure `requirementsOf`):
   - A trigger searching `repo:o/r label:ready -label:wip is:open` and an `add_labels` step with
     `["built"]` give the labels `ready`, `wip` and `built` on `o/r`.
   - `label:a,b` and `label:"x y"`.
   - `type:Bug` gives an issue type, and `type:issue` gives nothing.
   - A rule `data.labels contains 'bug'` in a decision, an action and a trigger filter.
   - `create_issue` labels and type, and `set_issue_type` with null skipped.
   - `{data.kind}` is unresolved, and a templated `repo` falls back.
   - Duplicates merge case-insensitively with their `usedBy`.
   - A declared requirement merges with an inferred one, and its color and description win.
   - Disabled steps still count.
   - A schema test: `requirements` entries with neither or both of `label` and `issueType` are
     rejected, as is a bad color.
2. **`test/requirements-script.test.ts`** (`requirementsScript`):
   - Bash and PowerShell output for a normal list.
   - A hostile name is quoted so both shells take it literally, checked against the expected
     strings. The name holds a single quote, `$(…)`, `;`, a backtick and `$env:X`.
   - A name with a newline is left out, with a comment.
   - Issue types and Azure DevOps tags become comments.
   - An empty list gives `# Nothing to set up.`
3. **`test/github/create-label.test.ts`**: with a mocked fetch, `create_label` POSTs the right body,
   treats a 422 already_exists as `created: false`, and makes a 403 give a clear error.
4. **`pipeline.requirements` / `pipeline.setup`**, in the same file or in `test/requirements.test.ts`
   with a fake gateway:
   - present, missing and unknown statuses;
   - setup creates only labels that are still missing;
   - setup skips Azure DevOps and unresolved names;
   - a failed read never throws.
5. **`test/forms.test.ts`** passes with `create_label` described, so every field has help.
6. **`test/user-guide.test.ts`** and **`test/doc-links.test.ts`** pass. **`npm run skill:catalog`**
   is re-run, and the catalog test passes.
7. `npm run typecheck` and `npm test`.

## Risks

- **Inference misses or over-reports.** Rules are free text, and only the `labels contains '…'`
  shape is read. The declared `requirements` list is the escape hatch. Over-reporting (`-label:x`)
  costs one unneeded label, not a failure.
- **Writing to a repo.** `create_label` is a new write tool, so AI steps can be granted it like
  `add_labels`. It can only add labels, and it never changes or deletes one. The setup command needs
  confirmation in the UI and CLI.
- **Shell injection through label names from imported files.** This is handled by single quotes with
  per-shell escaping and by dropping control characters, and test 2 checks it.
- **File compatibility.** A file with `requirements` won't import into an older build. Export leaves
  the key out when it is empty.
- **Rate limits.** One label read per repo per check. The automatic check runs only after Start and
  after an import.
