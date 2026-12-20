# 0315: Sample pipeline version tracking (#315)

**What was built.** Every sample has a required integer `sample.version` (all start at 1). `samples/versions.json` records each sample's version and a 16-digit content hash; `npm run samples` (and `--check`), through `src/core/sample-versions.ts`, fails with "raise sample.version" when what runs changed without a raise. Pipelines get a host-owned `origin` (sample, version, setup answers, the sample's own connection ids), set by `example.add` and kept on save, restore, copy, pipeline/project export and backup. Folder and checkout answers are dropped from exports and backups. New commands: `pipeline.update-status`, `pipeline.dismiss-update`, `pipeline.upgrade` (dry run with before/after YAML, `edited`, questions, problems, new connections; apply saves an **Upgraded** build, marks it Not reviewed, keeps id, name, project and running state, all or none for a set) and `example.add` `from` (New from latest). `ns pipeline upgrade`, `ns pipeline dismiss-update`, `ns example add --from`; `ns example list` shows versions. The app shows an **Update available** badge on Pipelines and Home rows, a canvas notice (Review upgrade…, New from latest…, Upgrade the whole set (N)…, Dismiss), an upgrade dialog with a diff and a tab per set member, and a Stop-old follow-up. USER-GUIDE, samples README, SPEC and the skill catalog were updated.

**Decisions taken** (open questions were unanswered; defaults from the intent, owner to confirm):
- An explicit, author-raised version guarded by a committed hash. The hash covers only what runs and what setup asks, so cosmetic edits (titles, descriptions, positions, comments) don't count.
- Pipelines made before tracking have no stored answers, so they get only New from latest, and only once their sample (recognized by `sampleOf()`) reaches version 2.
- No three-way merge: Upgrade replaces the user's edits, warns when `edited`, and the old build stays restorable in **Versions…**. `edited` compares `graphOf` with the newest import/upgrade build at the same origin version.
- Copies and imports keep the link; "retire" only means stopping the old pipeline. Nothing is archived or deleted.
- `putPipeline` was split into `savePipelineSync` plus the gateway reset, so a whole set saves in one transaction.
- Build departures: the status rides on `pipeline.overview`, not `pipeline.list` (the strict config list used on put); `update-status` also returns `left`; applying with answer errors throws "Nothing was changed…"; `sampleHash` strips the raw doc instead of calling `graphOf` to avoid a startup loop with the generated module; dialog questions are plain text inputs, without a connection picker.

**Alternatives turned down:**
- A content hash alone as the version (flags cosmetic edits) or the app version (flags every sample on every release).
- Merging user edits with sample changes; upgrading legacy pipelines in place by guessing answers.
- Aliases for renamed or removed samples, and notices for hand-made or file-imported pipelines.

**Notes:** typecheck and `npm test` passed (1809 tests). The catalog-size cap in `test/user-guide.test.ts` was raised from 45,000 to 47,000 for the `origin` field. The new `ns` commands and the UI were not run. The scratch files `scratch-debug.ts` and `test/zz-debug.test.ts` were committed in the build commit and should be removed.
