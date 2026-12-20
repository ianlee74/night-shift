# Plan for #315

Build these steps in order. Run `npm run typecheck` and `npm test` before each commit.

1. **Sample versions and the record.**
   - Files: `src/core/sample-versions.ts` (new), `src/core/samples.ts`, `src/shared/samples.ts`,
     `scripts/samples.ts`, every `samples/*.yaml`, `samples/versions.json` (new),
     `src/core/samples.generated.ts`.
   - Add `version: 1` to each sample's `sample:` block.
   - In `parseSample`, require `sample.version` and add `version` to `Sample` and `SampleInfo`.
     Return it from `example.list` in `src/host/engine-commands.ts`.
   - Write `sampleHash` and `checkVersions` in `src/core/sample-versions.ts`.
   - Make `scripts/samples.ts` check versions, write `versions.json`, and make `--check` fail when
     it is stale.
   - Run `npm run samples`.
   - Add `test/sample-versions.test.ts` and extend `test/samples.test.ts`.
   - Check: the tests pass. Editing a prompt in a sample without raising its version makes
     `npm run samples` fail with "raise sample.version".

2. **The origin field, and keeping it.**
   - Files: `src/core/graph.ts`, `src/host/engine-commands.ts`, `src/renderer/pages/pipeline/types.ts`.
   - Add `origin` to `PipelineConfig`, with its description.
   - Split `putPipeline` into a synchronous core, `savePipelineSync(v, { note?, source?, origin?,
     unreviewed? })` (validation, `putConfig`, `saveVersion`), and the async wrapper that resets the
     gateway. The option object replaces the bare `restoredNote` argument; update the callers.
   - A save keeps the stored origin.
   - Make `pipeline.restore` pass the restored build's origin.
   - Make `example.add` record the origin. `fillSample` returns the id map for the sample's own
     connections.
   - Make `docsFor` prefer the origin's sample.
   - Make `exportDoc` (`src/core/backup.ts`) and the project export (`src/core/project-export.ts`)
     drop the `checkout` and `folder` answers from `origin.answers`. Confirm that `rewriteImport`
     keeps `origin`.
   - Run `npm run skill:catalog`.
   - Add `test/sample-origin.test.ts` (without the dismiss case yet).
   - Check: the tests pass, and so does the catalog freshness test.

3. **Update status and Dismiss.**
   - Files: `src/core/samples.ts`, `src/host/engine-commands.ts`.
   - Add the sample getter `samplesNow()` and `setSamplesForTest()`. Make the host's sample
     lookups use it.
   - Write `updateFor`, add `update` to `pipeline.list`, and add `pipeline.update-status` (`update`
     plus `setIds`) for the canvas.
   - Add the `samples.dismissedUpdates` setting and `pipeline.dismiss-update`.
   - Add `test/sample-update-notice.test.ts` and the dismiss case in `test/sample-origin.test.ts`.
   - Check: the tests pass. `ns pipeline list --json` (or `pipeline.list` over the bridge) shows no
     `update` for freshly added samples.

4. **Upgrade in the host.**
   - Files: `src/core/samples.ts` (the `fillSample` `keep` option), `src/core/runs.ts` (the
     `"upgrade"` `VersionSource`), `src/host/engine-commands.ts`.
   - Move the answer checks from `example.add` into a shared helper.
   - Add `pipeline.upgrade` (dry run, edited flag, all-or-nothing apply), and clear the dismissal
     after an apply.
   - Add `from` to `example.add`.
   - Add `test/sample-upgrade.test.ts`.
   - Check: the tests pass. The existing `test/e2e-samples.test.ts`, `test/versions.test.ts` and
     `test/pipeline-copy.test.ts` still pass.

5. **`ns` commands.**
   - Files: `src/cli/index.ts`.
   - Add `pipeline upgrade <id>… [--set] [--dry-run]` (the dry run prints the diff with
     `lineDiff`), `pipeline dismiss-update <id>`, and `example add --from`. Add them to the help
     text.
   - Check: a CLI test in the style of the existing ones, if there is one for `example add`; or
     run `npx tsx src/cli/index.ts pipeline upgrade <id> --dry-run` against a dev home.

6. **The app.**
   - Files: `src/renderer/pages/pipeline/sample-update.ts` (new: pure helpers for the notice text,
     and whether the set action applies), `src/renderer/pages/pipeline/UpgradeDialog.tsx` (new),
     `src/renderer/pages/Pipelines.tsx`, `src/renderer/pages/home/PipelineRows.tsx`,
     `src/renderer/pages/pipeline/Versions.tsx`, `src/renderer/pages/pipeline/NewPipeline.tsx`,
     `src/renderer/pages/pipeline/SampleSetup.tsx`, `src/renderer/pages/pipeline/SampleChooser.tsx`,
     `src/renderer/pages/pipeline/pipeline.css`.
   - Build the **Update available** badge (from `pipeline.list`), the canvas notice (from
     `pipeline.update-status`), the dialog (with the diff, reusing
     the `vs-diff` look), New from latest (opening setup prefilled, plus the Stop follow-up),
     **Upgraded** in Versions…, and "Version n" on the sample page.
   - Add the helper tests to `test/sample-update-notice.test.ts`.
   - Check: run `npm run dev` and add Folder summarizer. Then, as a local change you don't commit,
     edit a prompt in `samples/folder-summarizer.yaml`, raise it to `version: 2`, and run
     `npm run samples`. Restart and check the badge, the notice, the dialog diff, Upgrade,
     Versions… → Restore, Dismiss, and New from latest → Stop. Revert the local change afterwards.

7. **Docs.**
   - Files: `docs/USER-GUIDE.md` (as in design.md), `samples/README.md` (a "Versions" section on
     `sample.version`, `versions.json`, and when to raise it), `docs/SPEC.md` (the samples paragraph:
     origin, `versions.json`, `updateFor`, `pipeline.upgrade`).
   - Check: `test/user-guide.test.ts`, `test/doc-links.test.ts`, `npm run typecheck` and `npm test`
     all pass.
