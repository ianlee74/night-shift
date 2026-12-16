# Plan for #300

Build these steps in order. Run `npm run typecheck` and `npm test` before each commit.

1. **Trigger description in the schema.**
   - Files: `src/core/graph.ts`, `src/renderer/pages/pipeline/types.ts`.
   - Add the optional `description` (max 500) to `Trigger`, and strip it from triggers in
     `graphOf`.
   - Add `test/trigger-description.test.ts`.
   - Run `npm run skill:catalog` to regenerate
     `skills/night-shift-pipeline/reference/catalog.md`.
   - Check: the new test and the catalog freshness test pass.

2. **Tooltip text for every box.**
   - Files: `src/renderer/pages/pipeline/boxes.ts`, `src/renderer/pages/pipeline/Inspector.tsx`.
   - Add `tipOf`. Give trigger boxes `description`. Steps fall back to `tipOf`.
   - Add the **Description** field to TriggerInspector (`trigger-description`).
   - Add `test/box-tips.test.ts`.
   - Check: the test passes. On a pipeline's canvas, hovering a trigger shows its generated text.

3. **Preview: readable scale, drag and keys, hover.**
   - Files: new `src/renderer/pages/pipeline/preview-pan.ts`, plus
     `src/renderer/pages/pipeline/preview.tsx` and `src/renderer/pages/pipeline/new-pipeline.css`.
   - Put `previewScale`, `clampPan` and `pannable` (over the boxes' real bounds) in
     `preview-pan.ts`.
   - In `preview.tsx`, add the pan state, the capture-phase pointer handlers, the arrow keys, the
     reset rules, and the `minScale` and `title` props.
   - Remove `pointer-events: none` from `.np-pv-box .gc`. Add the grab/grabbing cursors and the
     note **Drag the drawing to see the rest.**
   - Add `test/preview-pan.test.ts`.
   - Check: the test passes. In New pipeline → Import a file, and on Set up, a tall pipeline's
     preview drags and shows step tooltips. A click on a box selects nothing, and a small
     pipeline shows no drag note.

4. **Code-host needs for samples.**
   - Files:
     - `src/shared/samples.ts`: `SampleCodeHostNeed`, `SampleInfo.codeHost`;
     - `src/core/samples.ts`: export `substitute` as `fillPlaceholders`;
     - new `src/core/sample-requirements.ts`: stand-ins, markers for text inputs, normalised
       steps, connector types from the inputs and the sample's `connectors:`;
     - `src/host/engine-commands.ts`: `example.list` returns `codeHost` from a module-level
       cache, and its summary says so.
   - Add `test/sample-requirements.test.ts`. Leave out the "every need is declared" case until
     step 5.
   - Check: the test passes, and `ns call example.list --json` shows `codeHost`.

5. **Sample YAML: descriptions and declared requirements.**
   - Files: all 13 `samples/*.yaml`, `samples/README.md`, then `npm run samples` to regenerate
     `src/core/samples.generated.ts`.
   - Give every trigger a description (none has one). Every step already has one: expand those
     under 60 characters, and take out any `${`.
   - Add a `requirements:` entry, with a description of at most 100 characters and a colour, for
     every label and issue type each sample uses.
   - Extend `test/samples.test.ts`, and turn on the "every need is declared" case.
   - Check: `test/samples.test.ts`, `test/sample-requirements.test.ts`,
     `test/e2e-samples.test.ts` and `test/requirements.test.ts` pass.

6. **Sample page.**
   - File: `src/renderer/pages/pipeline/SampleChooser.tsx`, plus `new-pipeline.css` to remove
     the `.np-steps` / `.np-step` rules and add `.np-reqs` list styling.
   - Remove the pills and the toggle. Render
     `<Preview key={sample.id} title={null} minScale={0.6} …>`.
   - Add a new pure `src/renderer/pages/pipeline/sample-requirements-view.ts`
     (`requirementSections`), with **Connections**, **Where it works**, **Labels on the repo**,
     **Issue types** and **Settings with a default**. `SamplePage` renders it under
     **Requirements**.
   - Add `test/sample-requirements-view.test.ts`.
   - Check: the test passes. In the app, each sample's page shows the drawing at once at a
     readable size, and its Requirements match design.md.

7. **Cancel in every wizard.**
   - Files: `src/renderer/pages/settings/wizard/Frame.tsx` (remove the ✕; add
     `WizardCancelContext`, Cancel in `WizardNav`, and `WizardCancel`),
     `src/renderer/pages/settings/wizard/wizard.css` (only if spacing needs it), and
     `src/renderer/pages/settings/SlackWizard.tsx` (`<WizardCancel />` in its `Nav` helper, its
     done row and the row near line 354).
   - Before removing the ✕, check that every ConnectorWizard and SlackWizard screen ends in a nav
     row.
   - Add `test/wizard-cancel.test.ts`. If `Frame.tsx` won't render under vitest, move the
     context and `WizardCancel` into `wizard/cancel.tsx` and test that.
   - Check: the test passes. New pipeline, a connector guide and the Slack guide each show
     **Cancel** at the bottom and no ✕. Project import has no Cancel.

8. **Setup notice on every open while Not reviewed.**
   - Files: new `src/renderer/pages/pipeline/setup-notice.ts` (`checkOnOpen`) and
     `src/renderer/pages/Pipelines.tsx` (an effect on `saved.data`, run once per mount behind a
     ref).
   - Add `test/setup-notice.test.ts`.
   - Check: the test passes. Add two SDLC samples with a repo missing their labels, then open
     each one from Pipelines: both show "This pipeline needs N labels…". After **Mark reviewed**,
     reopening shows no notice.

9. **Docs.**
   - Files: `docs/USER-GUIDE.md` (the changes listed in design.md) and `docs/SPEC.md` (the
     `example.list` `codeHost` field and the trigger `description`).
   - Check: `test/user-guide.test.ts` and `test/doc-links.test.ts` pass, then
     `npm run typecheck` and the full `npm test`.
