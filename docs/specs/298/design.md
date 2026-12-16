# Design for #298: Only show active pipelines on the homepage

## Home: the pipelines section

Heading: **Active pipelines** (was **Pipelines**). Columns, row content, grouping, pulse, Start/Stop
and Pause/Resume are unchanged; only which rows show changes.

### States

1. **Some pipelines in flight, others idle**

   ```
   ACTIVE PIPELINES
   Pipeline            Last hour   In flight  Needs you  Today  Avg cost  Avg run time
   ● Triage            |·  |·        2          1         5     $0.04     1m 10s   [Stop] [Pause]
   3 more not active. All pipelines · 1 with problems to fix
   ```

   - Only rows with **In flight** above 0 (Needs you items count as in flight).
   - Footer: "N more not active." then the link **All pipelines** (opens Pipelines). When any of
     the hidden pipelines has problems to fix, " · K with problems to fix" in red.
   - No footer when every pipeline is in flight.
   - While all projects are shown, rows are grouped by project as now, but only projects with an
     active pipeline get a heading, and its "· N pipelines" counts the rows shown.

2. **Pipelines exist, none in flight**

   ```
   ACTIVE PIPELINES
   Nothing in flight right now. All pipelines
   ```
   With hidden problems: "Nothing in flight right now. All pipelines · 2 with problems to fix".

3. **No pipelines at all** (providers set up): unchanged, "No pipelines yet. Make one."
4. **First run** (no pipelines, no providers): unchanged, **Three things before the first shift**.
5. **Project chosen with no pipelines**: unchanged, "No pipelines in <project> yet. Open Pipelines".

Labels exactly as shown: **Active pipelines**, "Nothing in flight right now.", **All pipelines**,
"N more not active.", "K with problems to fix".

## Pipelines page

Unchanged: every pipeline, the bulk bar (**Pause all listed**, **Stop all listed**), no footer.

## Changes in docs/USER-GUIDE.md

- Glossary, **Pipeline** row: "One row on Home." → "One row on Pipelines, and on Home while it has
  work in flight."
- `## Home`, the **Pipelines:** bullet becomes **Active pipelines:** and starts: "the pipelines with
  work in flight (at least one item running or waiting on you), in name order (A to Z, case
  ignored). A pipeline's row appears when an item starts and goes when its last item finishes;
  idle and stopped pipelines with nothing in flight are listed on Pipelines only. Under the table,
  "N more not active" with **All pipelines** opens the full list, and "K with problems to fix"
  says when some of those hidden pipelines can't start. With pipelines but nothing in flight,
  Home says "Nothing in flight right now" with **All pipelines**." The rest of the bullet
  (grouping, row content, averages, arrows) stays, with "how many pipelines it has" →
  "how many of its pipelines are listed".
- `## Pipelines`, first sentence: "(the same rows as Home: …)" → "(the same rows as Home's
  **Active pipelines**, but every pipeline, active or not: …)". The sentence "Home doesn't have
  these buttons." stays.
- Pause paragraph ("its Home row", "on its Home row and in the Pipelines list"): still accurate for
  a pipeline with work in flight, so leave as is.
- `ns run --only` paragraph ("held pipelines on Home read **Held (ns run --only)**"): change to
  "held pipelines on Pipelines (and on Home, while they have work in flight) read …".
