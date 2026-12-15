# Plan for #266: Pipeline configuration setup

1. **Write the failing tests first.** Add `test/requirements.test.ts` (spec tests 1 and 4) and
   `test/requirements-script.test.ts` (spec test 2), importing from `src/core/requirements.ts`.
   *Check:* `npx vitest run test/requirements.test.ts test/requirements-script.test.ts` fails,
   because the module doesn't exist yet.

2. **Schema.** In `src/core/graph.ts`, add a `Requirement` schema and an optional
   `requirements: z.array(Requirement).optional()` on `PipelineConfig`:
   - `connector`, then exactly one of `label` and `issueType` (enforced with `.refine`);
   - optional `repo`;
   - optional `color` (`/^[0-9a-fA-F]{6}$/`);
   - optional `description` (max 100).

   Give every field a `.describe`. Make sure export leaves the key out when it is empty.
   *Check:* `npm run typecheck`, then the schema cases in `test/requirements.test.ts`.

3. **Inference and script.** Create `src/core/requirements.ts` with `requirementsOf` and
   `requirementsScript`, as the spec's tables describe:
   - use `qualifiers` / `reposIn` from `src/shared/github-search.ts`;
   - add a small regex for `labels contains '…'` rules;
   - leave out names with control characters;
   - quote per shell.

   *Check:* the pure tests from step 1 pass.

4. **`create_label` tool.**
   - In `src/codehost/tools.ts`, add `create_label` (`access: "write"`) with described fields
     `repo`, `name`, `color`, `description`. Each field's help has an example.
   - In `src/github/client.ts`, add `createLabel(repo, {name, color, description})`. It POSTs
     `/repos/{repo}/labels` and treats 422 already_exists as `{ created: false }`.
   - Wire it in `src/connectors/github.ts`.
   - In `src/connectors/azure-devops.ts`, make the tool throw "Azure DevOps makes a tag the first
     time it is used; there is nothing to create", or leave it out of the Azure DevOps tool list,
     whichever the shared tool list allows.
   - Add `test/github/create-label.test.ts`.

   *Check:* `npx vitest run test/github/create-label.test.ts test/forms.test.ts`.

5. **Host commands.** In `src/host/engine-commands.ts:1323` (next to `pipeline.check`), add:
   - `pipeline.requirements` (read): `{ id } | { config }` → `{ items, canCreate }`. It does the
     batched `list_labels` / `list_issue_types` reads through `e.gateway.callAsOwner`, with at most 4
     at once, and catches every read error into `unknown`. It reads the `repos` tool for fallbacks.
   - `pipeline.setup` (write): it checks again, then creates the requested missing GitHub labels.

   In `src/host/commands.ts`, add `ns pipeline requirements <id> [--script bash|powershell]` and
   `ns pipeline setup <id> [--yes]`, with a y/N prompt, to the usage text and parser (near line 512).
   *Check:* the command tests in `test/requirements.test.ts` pass with a fake gateway. Run
   `npx vitest run test/complete.test.ts` if the CLI completion list is checked there.

6. **Setup dialog.** Add `src/renderer/pages/pipeline/Setup.tsx`, laid out as in `design.md`, with
   styles in `pipeline.css`. Add the **Setup…** button to the canvas bar in
   `src/renderer/pages/Pipelines.tsx:271`, before **Versions…**, as `setModal("setup")`.
   *Check:* `npm run typecheck`, then by hand in `npm run dev`: open a pipeline with a `label:`
   trigger, and see the rows, the statuses and Copy.

7. **Notice after Start and import.** In `Pipelines.tsx`, after a successful Start, call
   `pipeline.requirements` and show the notice from `design.md` if anything is missing. In
   `NewPipeline.tsx` / `SamplePicker.tsx`, after a sample import, open the new pipeline with the same
   check. In `src/core/samples.ts` `needsOf`, add "Labels on the repo" when the sample's pipeline
   infers or declares labels.
   *Check:* by hand: import **Issue to PR** into a repo without the label, and the notice shows.
   Start it, and nothing is blocked. `npx vitest run test/e2e-samples.test.ts` still passes.

8. **Sample.** In `samples/issue-to-pr.yaml`, add
   `requirements: [{ connector: "${github}", repo: "${repo}", label: "${label}", color: …,
   description: "Night Shift builds issues with this label" }]`. Document `requirements` in
   `samples/README.md`. Run `npm run samples` to regenerate `src/core/samples.generated.ts`.
   *Check:* `npx vitest run test/e2e-samples.test.ts`.

9. **Docs.**
   - `docs/USER-GUIDE.md`:
     - a new `#### Setup` under the pipeline page, next to Check now / Test item / File;
     - a new `### Requirements: what a pipeline needs set up` in "Configuring pipelines in depth",
       with the inference table, the `requirements` key with an example, statuses, the script and
       Create;
     - a mention in "The pipeline file";
     - the `ns pipeline requirements` / `setup` commands.
   - `docs/GITHUB.md`: `create_label` and the label check.
   - `docs/AZURE-DEVOPS.md`: tags are made on first use, and types are report-only.
   - `docs/SPEC.md`: the module and commands.
   - Run `npm run skill:catalog`.

   *Check:* `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`, plus the catalog test.

10. **Finish.** Run `npm run typecheck` and `npm test`, both clean, then commit.
