# Intent for #315: Sample pipeline version tracking

This is the intent comment on the issue, with its open questions settled. Nobody had answered them
when this spec was written, so each one is settled here with the default suggested in the
assessment notes. **These are assumptions waiting for the owner's confirmation**: the owner can
change any of them by reviewing the spec PR.

## Summary

Record which sample a pipeline was made from, which version of that sample, and the setup answers
given. Tell the user when a newer version of that sample ships. Let them either:

- upgrade the pipeline in place, after reviewing a diff, or
- make a new pipeline from the new version and retire the old one.

## Type and rationale

Feature. Samples have no version today, and a pipeline doesn't store where it came from.
`sampleOf()` only guesses the sample from step ids and kinds, so nothing can tell an old copy from a
current one.

## Problem or goal

Samples (`samples/*.yaml`) are bundled into the app (`samples.generated.ts`), so a new app release
can change them without the user knowing. Users who added a sample earlier keep the old shape and
never hear that a better one exists. Goal:

- Give each sample a version. When `example.add` creates a pipeline, save the sample id, its version
  and the setup answers on the pipeline.
- Show a notice on Pipelines and on the canvas when the bundled sample is newer than the one the
  pipeline came from.
- Offer **Upgrade**: show the changes first, apply them as a new pipeline version (which
  `pipeline.restore` can undo), and mark the pipeline Not reviewed again.
- Offer **New from latest**: add the new version as a separate pipeline, so the user can switch over
  and retire the old one.

## Affected areas (from the intent)

- `samples/*.yaml`, `samples/README.md`, `scripts/samples.ts` (behind `npm run samples`),
  `src/core/samples.generated.ts`
- `src/core/samples.ts` (`parseSample`, `fillSample`, `sampleOf`, `docsFor`)
- `src/shared/samples.ts` (`SampleInfo`, `SampleAdded`)
- `src/core/graph.ts` (`PipelineConfig`: a new origin field next to `unreviewed`)
- `src/host/engine-commands.ts` (`example.add`, `pipeline.list`, `pipeline.versions` and
  `pipeline.restore`, the new upgrade commands)
- `src/core/runs.ts` (pipeline versions)
- `src/renderer/pages/Pipelines.tsx`; `src/renderer/pages/pipeline/*` (NewPipeline, SampleChooser,
  setup-notice); `src/renderer/pages/home/PipelineRows.tsx`
- `docs/USER-GUIDE.md`, `docs/SPEC.md`, `samples/docs/*`

## Acceptance hints (from the intent)

- A pipeline added from a sample records the sample id, its version and the answers. This survives
  export and import.
- When a sample's version goes up, the pipelines made from it show an "update available" notice.
  When it doesn't, they don't.
- Upgrade shows a diff before applying and saves the result as a new pipeline version. It sets the
  pipeline to Not reviewed, keeps the user's answers and connections, and can be rolled back.
- New from latest makes a second, stopped pipeline and leaves the old one alone.
- Dismissing the notice for a version keeps it hidden until a newer version appears.
- The user guide and the samples README describe all of this, and the tests pass.

## Open questions, settled (assumed defaults, owner to confirm)

1. **What is a sample's version?** An explicit integer, `sample.version`, that the author raises.
   A committed record (`samples/versions.json`) holds each sample's version and a hash of its
   content. `npm run samples` and a test fail when a sample's content changes but its version
   doesn't. A content hash alone would flag cosmetic edits as new versions. The app version would
   flag every sample on every release.
2. **Pipelines made before this feature.** Their answers weren't stored, so they get no in-place
   Upgrade. `sampleOf()` still recognizes them, and once that sample's version is 2 or higher (it
   has changed since tracking began), their canvas offers **New from latest…** with a notice that
   can be dismissed.
3. **Pipelines the user has edited since.** No three-way merge. The upgrade dialog warns that the
   user's changes will be replaced and shows the full diff from the current pipeline to the new
   filled sample. The old version stays in **Versions…** and can be restored.
4. **Copies.** A copy keeps the link to the sample, so it gets the notice too. Pipeline export and
   import keep the link as well.
5. **Grouped samples (SDLC).** Each member shows its own notice. When two or more pipelines in the
   same project came from the same group and have updates, the notice also offers **Upgrade the
   whole set…**, which upgrades all of them together or none.
6. **"Retire".** Retiring means stopping the old pipeline. After **New from latest**, the app
   offers to stop it. Nothing is archived or deleted.
