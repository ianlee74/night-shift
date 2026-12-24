# Plan for #360

Build these steps in order. Run `npm run typecheck` and `npm test` before each commit.

1. **SVG check in core.**
   - Files: `package.json`, `package-lock.json`, `THIRD-PARTY-NOTICES.md`, new
     `src/core/svg-icon.ts`, `src/core/project-icon.ts`, `test/project-icon.test.ts`.
   - Add `sax` (`^1.6.1`) to `dependencies` and `@types/sax` to `devDependencies`, then run
     `npm run notices`.
   - Write the new cases in `test/project-icon.test.ts` first.
   - In `svg-icon.ts`, add `looksLikeSvg(bytes)` and `checkSvg(bytes)`, with a comment that showing
     the icon through `<img>` is what keeps it safe. To avoid an import cycle, `checkSvg` returns the
     problem's message or null, and `iconOf` throws the `IconError`.
   - In `project-icon.ts`, extend `IconMime`, `sniffImage`, `iconOf`, `iconExt` and the header
     comment, and give `IconError` its `code`.
   - Check: `npx vitest run test/project-icon.test.ts test/third-party-notices.test.ts`.

2. **Host and CLI.**
   - Files: `src/host/engine-commands.ts`, `src/cli/index.ts`, `test/project-export.test.ts`.
   - Pick the import note by `err.code`. Update the notes, the `project.icon-set` summary and the
     `project icon` help line.
   - Change the rejected-icon test to GIF bytes. Add the round trip, malformed and oversized cases.
   - Check: `npx vitest run test/project-export.test.ts`. With a development host running,
     `ns project icon <id> logo.svg` answers "Set the icon of … (image/svg+xml, N KB)."

3. **Choosing a file in the app.**
   - Files: `src/renderer/lib.ts`, `src/renderer/pages/settings/Projects.tsx`.
   - Before editing, choose a PNG over 256 KB in the running app and note whether the `blob:` load is
     blocked. Put the result in the pull request.
   - Add a `data:` URL helper, used by `fileToBase64` and `imageToIconPng`, and remove the object URL
     from `imageToIconPng`. Leave `download`'s alone.
   - Send SVG files straight to the host in `chooseIcon`, and update its comment.
   - Check in the app: the large PNG is accepted and scaled; a JPEG and a WebP still work; an SVG
     sets the icon; a broken SVG shows its own message.

4. **Showing it whole.**
   - File: `src/renderer/styles.css`.
   - Add the `object-fit: contain` rule for `img` sources starting `data:image/svg+xml`, on the four
     icon classes named in spec.md.
   - Check in the app: go through the by-hand list in spec.md, places and SVG shapes both. An
     existing PNG icon looks the same as before.

5. **Docs.**
   - Files: `docs/USER-GUIDE.md`, `docs/SPEC.md`, as listed in design.md.
   - Check: `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`, search the repo for
     "PNG, JPEG or WebP" and "PNG, JPEG and WebP" to find any text left behind (`docs/specs/` aside),
     then `npm run typecheck` and the full `npm test`.
