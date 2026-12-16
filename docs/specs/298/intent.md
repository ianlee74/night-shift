# Intent for #298: Only show active pipelines on the homepage

Type: Feature.

## Summary

On Home, the Pipelines section lists only the pipelines that have work in flight right now, not
every pipeline. The full list stays on the Pipelines page.

## Problem or goal

Home is meant to be the at-a-glance "what's happening now" page. Its Pipelines table shows one row
for every pipeline in the selected project (or in all projects), including stopped and idle ones,
so the active ones get lost. Home should show only pipelines whose row has `inFlight > 0`: the same
count as **In flight** on Home and **N active** on a pipeline's Live view.

`PipelineRows` is shared by `Overview.tsx` (Home) and `Pipelines.tsx`, so the filter applies on
Home only.

## Acceptance

- Home lists only pipelines with at least one item in flight, still in name order, still scoped by
  the selected project, and still grouped by project while all projects are shown.
- A row appears or disappears as work starts and finishes, through the existing `work.changed`
  refresh.
- The Pipelines page still lists every pipeline, with Start/Stop, Pause/Resume and the bulk bar.
- When pipelines exist but none is in flight, Home shows a clear empty message with a link to
  Pipelines, not "No pipelines yet. Make one".
- First run (no pipelines and no providers) is unchanged.
- The user guide is updated in the same change; `npm run typecheck` and `npm test` pass.

## Open questions and how they are settled

Nobody has answered the open questions on the issue yet. The assessment confirmed one against the
code and suggested defaults for the rest; this spec takes those defaults.

1. **Does "in flight" include Needs you?** Yes, already. `src/core/runs.ts` counts `inFlight` over
   work in stage `running` or `needs_you`, so a pipeline waiting on the owner has `inFlight > 0`
   and shows. No engine change.
   Pipelines with problems to fix but nothing in flight are not listed, but Home doesn't hide them
   silently: a line under the table says how many hidden pipelines have problems to fix and links
   to Pipelines.
2. **Linger after a run ends?** No. The filter is a plain `inFlight > 0`; the row goes on the next
   refresh after its last item finishes.
3. **Rename the section?** Yes: **Active pipelines**, with a link to Pipelines for the full list.
4. **Start/Stop for idle pipelines only on the Pipelines page?** Yes. Rows that do show on Home keep
   their Start/Stop and Pause/Resume.
