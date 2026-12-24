# 0360: Support SVG icons (#360)

**What was built.** An SVG works as a project icon from **Choose icon…**, `ns project icon` and a project zip (as `icon.svg`). New `src/core/svg-icon.ts` recognises an SVG by its first tag and checks it with `sax`, now a direct dependency (it already shipped through `electron-updater`). A refused SVG gets a message saying why; `IconError` has a `code` (`type`, `size`, `svg`) that also picks the zip import note. The app's scaling of other images was fixed too. USER-GUIDE, SPEC and CLI help were updated. Tests: `project-icon`, `project-export`, and `e2e/project-icons.mjs`, run by the graph smoke test.

**Decisions taken** (the first two are the intent's open questions, settled by default; the owner hadn't answered them when the spec was written):
- Store the SVG unchanged: it stays sharp at any size, and the host has no image conversion in the icon path. Comments and author details in it therefore go into project exports.
- The app, the CLI and zip import share one host check, which goes by content, not by file name.
- What protects the app is showing the icon only through `<img>` with a `data:` URL, where scripts don't run and nothing external loads. Never inline the markup. The host's check is not a sanitizer; refusing scripts and entities is a courtesy to whoever opens an exported `icon.svg`.
- Refused: not UTF-8, not well-formed, no SVG namespace, its own entities, scripts. External references are accepted, because many exported logos have them; they just don't load.
- SVG icons use `object-fit: contain`, so a wide logo isn't cropped. Other icons keep `cover`.
- Other images are scaled from a `data:` URL. The Content-Security-Policy blocked the `blob:` one (confirmed in the running app), so nothing was being scaled and a 704 KB PNG was refused.
- Departure from the spec: the file is parsed in 1 KB pieces, not one `write()`. `sax` takes quadratic time on some input, and crafted SVGs under 256 KB hung it for minutes. A non-standard `<!…` over 1 KB, or nesting beyond about 500 levels, is refused as damaged.
- Departure from the spec: when a file uses entities it declares itself, the entities message comes before the damaged and namespace ones, because `sax` reports such entities as errors.

**Alternatives turned down:**
- Converting SVG to PNG, or cleaning and rewriting the file.
- Loosening the Content-Security-Policy to allow `blob:`, or raising the 256 KB limit.

**Notes:** in the build session typecheck and `npm test` passed (2140 passed, 9 skipped). `npm run e2e` passed the new icon check, then **failed** at "the item finishes", as it did before any app change; the cause wasn't looked into and the rest of the smoke test didn't run. `ns project icon` was not run against a live host.
