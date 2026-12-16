# Design for #292: Pipeline list grouping by project

## Screens
`PipelineRows` draws one table, which appears on two screens:
- **Home**: the **Pipelines** section.
- **Pipelines**: the list of pipelines (before one is opened).

Both screens change the same way. The column headers stay the same: **Pipeline**, **Last hour**,
**In flight**, **Needs you**, **Today**, **Avg cost**, **Avg run time**.

## States

### All projects shown, at least one pipeline in a project (grouped)
```
Pipeline                 Last hour   In flight  Needs you  Today  Avg cost  Avg run time
[AC] Acme · 2 pipelines
 ● Fix bugs              ─|──•──        1          0         4     $0.12     3m
 ● Triage                ───────        0          0         0       –        –
[ée] école · 1 pipeline
 ● Summaries             ───|───        0          0         2     $0.03     40s
No project · 1 pipeline
 ● Scratch               ───────        0          0         0       –        –
```
- Heading row: the project's 16px icon tile (its uploaded image, or its initials), then the
  project's name in bold, then " · N pipeline" or " · N pipelines" in small dim text. The heading
  spans the whole table width, has no hover highlight and does nothing when clicked.
- The last group, **No project**, has no icon and appears only when some pipeline has no project.
- Projects are sorted A to Z, ignoring case and accents, with numbers in natural order. Inside a
  group, pipelines are in name order.
- Pipeline rows: state dot, then the name, then the **Not reviewed** badge when it applies. There is
  no project icon before the name and no project tag after it. Everything else is as today.

### One project chosen in the side menu
Unchanged from today: "Showing <project>" with **Show all projects** above, then a flat list of
that project's pipelines with no headings, icons or tags.

### No projects, or no pipeline in any project
A flat list in name order with no headings, the same as today without the icon and tag.

### No pipelines
Unchanged: "No pipelines yet. **Make one**."

## Labels
- Heading: `<project name>` + ` · 1 pipeline` / ` · N pipelines`. A project with a blank name shows
  its id.
- The heading for pipelines in no project: **No project**.

## Changes to docs/USER-GUIDE.md
- **Home → Pipelines bullet** (around line 258). Replace the opening
  "one row per pipeline, in name order (A to Z, case ignored): …" with:
  "one row per pipeline, in name order (A to Z, case ignored). While all projects are shown, the
  rows are grouped by project: a heading with the project's icon (or initials), its name and how
  many pipelines it has, projects A to Z, and pipelines in no project last under **No project**.
  Each row has a dot (green running, …" (the rest of the bullet stays the same).
- **Pipelines section** (around lines 455-456). Remove "the project's icon," from the list of row
  parts. Replace the sentence "While all projects are shown, the small icon before a pipeline's name
  is its project's icon … With one project chosen in the side menu the icon is hidden." with:
  "While all projects are shown, the list is grouped by project: each project has a heading with its
  icon (or its initials when it has none), its name and its number of pipelines. Projects are listed
  A to Z, and pipelines in no project come last under **No project**. With one project chosen in the
  side menu, or with no projects, the list isn't grouped."
- **Projects → Icon** (around line 2566). Replace "The same icon shows on the pipeline rows in
  **Pipelines** and Home while all projects are shown." with "The same icon shows on the project's
  heading in the pipeline list on **Pipelines** and Home while all projects are shown."
