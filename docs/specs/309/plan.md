# Plan for #309

1. **Filter item-field names at the source.** In `src/core/requirements.ts`, start `add()` with
   `if (FIELD.test(name)) return;`. Remove `unresolved?` from `Needed` and from the object `add()`
   builds. In `expandRows`, drop the `unresolved` spread. Rows with repos get `status: "unknown"`,
   and rows without get `"unresolved"`. Update the `expandRows` doc comment ("a repo that can't be
   told is unresolved").
   *Check:* `npx vitest run test/requirements.test.ts`. The old "keeps a name … as unresolved" test
   fails as expected.

2. **Remove the field from the row type and its readers.** Remove `unresolved?: string` from
   `RequirementRow` in `src/shared/requirements-script.ts`. Remove `&& !r.unresolved` /
   `&& !x.unresolved` in `src/host/requirements-check.ts` (two places), `src/cli/index.ts` (~line
   702) and `src/renderer/pages/pipeline/Setup.tsx` (`makeable`). Make the **Can't tell** tooltip in
   `Setup.tsx` always `"The repo isn't known ahead of time"`. In `src/core/sample-requirements.ts`,
   drop `n.unresolved ||` (keep the `FIELD` test).
   *Check:* `npm run typecheck` passes (both tsconfigs). It reports any reader that was missed.

3. **Update the tests** in `test/requirements.test.ts` as listed in spec.md "Tests that prove it"
   (1–6). Import `expandRows`, and for the sample regression import the generated samples.
   *Check:* `npx vitest run test/requirements.test.ts` passes.

4. **Update the docs.**
   - `docs/USER-GUIDE.md`, Setup section: change the **Can't tell** bullet to "the repo comes from
     an item field or isn't known, so it can't be checked ahead of time." Add one sentence after the
     table bullets: "A label or issue type whose name comes from an item field (`{{type}}`) isn't
     listed: it is only known per item."
   - `docs/USER-GUIDE.md`, "Requirements: what a pipeline needs set up": replace the
     **Can't tell.** paragraph with **Item fields.** "A name that holds an item field
     (`{{data.kind}}`, `{{type}}`) is only known per item, so it is left out: it is never listed,
     checked or created. List the values it can take with the `requirements` key if you want them
     checked." Keep the heading and anchors as they are.
   - `docs/SPEC.md` § Pipeline requirements (Setup): add "names holding `{{…}}` are left out" to
     the `requirementsOf` bullet, and "`unresolved` when the repo can't be told" to `expandRows`.
   *Check:* `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.

5. **Full check.** `npm run typecheck` and `npm test`. Then, by hand (optional): open Setup on an
   SDLC 1 Intent pipeline and confirm there is no `{{type}}` row and the seven labels are listed.
