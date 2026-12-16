# Plan for #296: Pipeline lists formatting updates

1. **Add the band token.** `src/renderer/styles.css`: add `--group-band: #303852;` after
   `--raised` in `:root`, and `--group-band: #dce4fa;` after `--raised` in
   `:root[data-theme="light"]` and in the `@media (prefers-color-scheme: light)`
   `:root[data-theme="system"]` block.
   Check: `grep -c -- "--group-band:" src/renderer/styles.css` prints 3.

2. **Restyle the heading row.** `src/renderer/pages/home/home.css`, rule `.ov-rows .ov-group th`:
   add `background: var(--group-band);`, `border-top: 1px solid var(--border);` and
   `box-shadow: inset 3px 0 0 var(--accent);`, change
   `font-size` to `16px` and `padding` to `10px`; keep `text-align`, `color`, `font-weight`,
   `cursor: default`. Update the comment above it ("shaded band; no hover, not clickable").
   Check: `npm run dev`, Home with All projects: headings sit on a tinted band, name larger than
   pipeline names, hovering a heading changes nothing.

3. **Enlarge the heading icon only.** `src/renderer/pages/home/home.css`, after `.ov-group-name`:
   ```css
   .ov-rows .ov-group .proj-icon {
     width: 24px;
     height: 24px;
     font-size: 11px;
     border-radius: 6px;
     margin-right: 8px;
     vertical-align: middle;
   }
   ```
   Do not touch `.proj-icon` in `project-note.css`.
   Check: in the app, project icons (image and initials) in headings are 24px and centred on the
   name; the Project avatar in the side menu and anything else using `.proj-icon` is unchanged.

4. **Test.** New `test/pipeline-group-heading.test.ts` with the four cases in spec.md "Tests"
   (token count equals `--raised:` count; heading rule uses `var(--group-band)`, not
   `var(--raised)`, font-size > 14px, accent inset edge; scoped `.proj-icon` rule at 24×24; shared `.proj-icon` still
   16px). Parse rules with a regex on the selector, as `test/theme-tokens.test.ts` does.
   Check: `npx vitest run test/pipeline-group-heading.test.ts` passes.

5. **User guide.** `docs/USER-GUIDE.md`: in the Home **Pipelines** bullet (around line 260) and the
   Pipelines page paragraph (around line 458), say each project's heading is a shaded band with a
   larger icon and name (wording in design.md).
   Check: `npx vitest run test/user-guide.test.ts test/doc-links.test.ts` passes.

6. **Full checks.** `npm run typecheck` and `npm test`. Then the manual check in spec.md (dark,
   light and follow-Windows themes; Home and Pipelines; one project chosen shows no headings).
