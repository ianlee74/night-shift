---
issue: 360
type: Feature
risk: medium
files_touched:
  - package.json
  - package-lock.json
  - THIRD-PARTY-NOTICES.md
  - src/core/svg-icon.ts
  - src/core/project-icon.ts
  - src/host/engine-commands.ts
  - src/cli/index.ts
  - src/renderer/lib.ts
  - src/renderer/pages/settings/Projects.tsx
  - src/renderer/styles.css
  - test/project-icon.test.ts
  - test/project-export.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
---

# Spec for #360: Support SVG icons

## Goal

An SVG file works as a project icon from the app, from `ns project icon` and in a project zip. It is
stored as it is, shown sharp and uncropped, and a file that can't be used gets an error saying why.

## Scope

1. **Host check** (new `src/core/svg-icon.ts`, `src/core/project-icon.ts`): recognise SVG by content,
   validate it, store it as `image/svg+xml`, export it as `icon.svg`.
2. **Messages** (`project-icon.ts`, `engine-commands.ts`, `src/cli/index.ts`): name the four formats,
   and say what is wrong with a refused SVG.
3. **App** (`Projects.tsx`, `lib.ts`): send an SVG unchanged, and make the PNG conversion of other
   images load under the page's Content-Security-Policy.
4. **Display** (`styles.css`): show an SVG icon whole instead of cropping it to a square.
5. **Dependency:** `sax` becomes a direct dependency, with `@types/sax` for development. `sax` 1.6.1
   is already installed and shipped through `electron-updater` → `builder-util-runtime`.
6. **Docs:** `docs/USER-GUIDE.md` and `docs/SPEC.md` (see design.md).

## Non-goals

- No SVG to PNG conversion, and no cleaning or rewriting of SVG files.
- No change to the 256 KB limit, the database, the project file format or the
  Content-Security-Policy.
- No change to how PNG, JPEG and WebP icons are displayed, or to icons already stored.
- `src/host/files.ts` keeps refusing SVG. It is the image viewer's loader, not project icons.
- No other icons: connector, pipeline and app icons stay as they are.

## Behaviour

### Recognising an SVG

`sniffImage(bytes)` checks PNG, JPEG and WebP first, as now, then returns `"image/svg+xml"` when
`looksLikeSvg(bytes)` holds. `IconMime` gains `"image/svg+xml"`, and `iconExt` returns `"svg"` for it.
The declared type and the file name are ignored, as today.

`looksLikeSvg` only decides which kind of file this is, so that a broken SVG gets an SVG error:

- Read the bytes as Latin-1 with NUL bytes dropped and a leading UTF-8 or UTF-16 byte order mark
  skipped. A UTF-16 SVG is then recognised too, and can get the encoding message.
- Only whitespace may come before the first `<`.
- Walk from `<` to `<` with `indexOf`: skip `<!--…-->` comments, skip past `<?` and `<!`, and look at
  the first real tag. The file looks like an SVG when that tag's name, without any prefix, is `svg`.
- It is a linear scan with no backtracking regular expression, because it runs before the size check.

An HTML page that contains an `<svg>` is therefore not an SVG, and gets the general message.

### Checking an SVG

`iconOf(bytes)` decides the type, then checks the size, then calls `checkSvg(bytes)` for an SVG, so
nothing over 256 KB is parsed. `checkSvg` throws the first problem it finds, in this order:

| Check | Refused when |
| --- | --- |
| Encoding | The bytes aren't valid UTF-8 (`TextDecoder` with `fatal: true`), or the XML declaration names another encoding, except as below |
| Well-formed | `sax` in strict mode reports any error, or there isn't exactly one root element |
| Namespace | The root element isn't `svg` in `http://www.w3.org/2000/svg` |
| Entities | The doctype has an internal subset (`[…]`) |
| Scripts | There is a `script` element, an attribute whose name starts with `on`, or an `href` whose value starts with `javascript:` |

- **Encoding.** A declaration of `utf-8` or `us-ascii` is fine. `iso-8859-*` and `windows-125*` are
  fine when every byte is ASCII, because older Illustrator files declare `iso-8859-1` that way.
  Anything else is refused.
- **Parser.** `sax.parser(true, { xmlns: true, strictEntities: true })`, with an `onerror` that
  throws. Pass the whole text in one `write()` followed by `close()`: `sax` limits its buffers to
  64 KB between writes, and an embedded image can make one attribute longer than that.
- **Order.** Parse the whole file for well-formedness first, noting what the later checks need, then
  report in the table's order.
- **Scripts.** Compare local names, ignoring case and prefix, anywhere in the file, including inside
  `foreignObject`. Drop whitespace and control characters from an `href` before comparing it.
- **A plain doctype is accepted**, such as the common
  `<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "…">`. Nothing is fetched.
- **External references are accepted** (web fonts, linked images, stylesheets), because many exported
  logos have them. They don't load where Night Shift shows the icon; see Safety.

The bytes are stored exactly as given.

### Messages

`IconError` gets a `code`: `"type"`, `"size"` or `"svg"`.

| Code | Message |
| --- | --- |
| `type` | An icon must be a PNG, JPEG, WebP or SVG image. |
| `size`, not an SVG | The icon is N KB; the most is 256 KB. Use a smaller image (256×256 is plenty). *(unchanged)* |
| `size`, SVG | The icon is N KB; the most is 256 KB. Simplify the SVG, or use a 256×256 PNG. |
| `svg`, encoding | The SVG isn't saved as UTF-8. Save it as UTF-8 and try again. |
| `svg`, not well-formed | The SVG is damaged: it isn't valid XML (line N). Export it again and try again. |
| `svg`, namespace | The SVG has no `xmlns="http://www.w3.org/2000/svg"` on its svg tag, so it can't be shown. Export it again as a standalone SVG file. |
| `svg`, entities | The SVG declares its own entities, which icons can't use. Export it again as plain SVG. |
| `svg`, scripts | The SVG contains a script, which icons can't use. Export it again without scripts. |

The app and the CLI show these as they do today's icon errors.

On zip import a refused icon is still left out with a note, and the project still imports.
`readProjectInput` picks the note by `code`, not by looking for "KB" in the message:

- `type`: "The icon in the file isn't a PNG, JPEG, WebP or SVG image, so it was left out."
- `size`: "The icon in the file is too big (the most is 256 KB), so it was left out." (unchanged)
- `svg`: "The icon in the file was left out. " followed by the message above.

The `project.icon-set` summary and the CLI help line name PNG, JPEG, WebP or SVG.

### Choosing a file in the app

`chooseIcon` in `Projects.tsx`:

- **An SVG** (type `image/svg+xml`, or a name ending in `.svg` in any case) goes to the host unchanged
  through `fileToBase64`.
- **Any other file** goes through `imageToIconPng` and is saved as a 256×256 PNG. If the browser can't
  decode it, the original goes to the host, which decides, as now.

This choice is only about scaling; the host still decides by content. An SVG named `logo.png` fails to
decode and goes to the host as it is. A PNG named `logo.svg` reaches the host unscaled and is stored
as a PNG if it is within the limit.

`imageToIconPng` loads the image from a `data:` URL (`FileReader.readAsDataURL`, through a helper
shared with `fileToBase64`) instead of `URL.createObjectURL`. The policy in `index.html` already
allows `data:`. If the `blob:` load is blocked today, as expected, this has visible effects: large
PNG, JPEG and WebP files get scaled instead of refused, and other formats Chromium decodes, such as
GIF and BMP, work from the app. That is what the guide already says **Choose icon…** does.

### How an SVG icon looks

- The SVG is fitted whole inside the icon area, centred, with its proportions kept. A wide logo has
  space above and below, as a wide PNG chosen in the app does.
- One rule in `styles.css` sets `object-fit: contain` for images whose `src` starts with
  `data:image/svg+xml`, on `.proj-avatar-img`, `.proj-opt-icon`, `.pj-icon` and `.pj-icon-tile img`.
  Those four cover every place a project icon shows. Other icons keep `cover`.
- **Only a `viewBox`:** fills the area, using the `viewBox`'s proportions.
- **Small size (24×24):** enlarged to fill the area, and stays sharp. With no `viewBox`, Chromium is
  expected to derive one from the width and height; check this in the app.
- **No size and no `viewBox`:** the browser's default 300×150 area is used, so the drawing may look
  small or cut off. It is accepted.
- Round avatars still cut the corners of a square icon, as they do for a PNG.

### Safety

- **What protects the app is how it shows the icon:** always `<img src="data:image/svg+xml;base64,…">`.
  Browsers run no scripts and load no external resources in an SVG shown that way. The markup must
  never be put in the page with `dangerouslySetInnerHTML`, `<object>`, `<iframe>` or `<embed>`.
- Refusing scripts and entities is a courtesy to whoever opens `icon.svg` from an exported zip. It is
  not a complete sanitizer, and code comments and docs must not call it one.
- `sax` neither fetches external files nor expands declared entities.

### Export and import

An SVG icon is written to the zip as `icon.svg`, with `project.icon: icon.svg`. Import finds the entry
by the name in the file and checks its content as above. A Night Shift version without this change
imports the project without the icon, with its existing note.

## Edge cases

- **Byte order mark, XML declaration, comments or doctype before `<svg>`:** accepted.
- **Prefixed root (`<svg:svg xmlns:svg="…">`):** accepted.
- **Inkscape and Illustrator metadata in other namespaces:** accepted when the prefixes are declared;
  an undeclared prefix is not well-formed.
- **Illustrator files with an entity list in the doctype:** refused with the entities message.
- **Truncated file, mismatched tags, undefined entity (`&nbsp;`), text or a second element after the
  root:** refused as damaged.
- **Gzipped `.svgz`:** not text, so it gets the general message.
- **Empty file:** the host's existing "The image data is needed."
- **Replacing an SVG icon with a PNG, or the reverse; Remove icon:** work as today.
- **Animated SVG:** may animate. Not restricted.

## Tests that prove it

`test/project-icon.test.ts`:

- `sniffImage` returns `image/svg+xml` for a plain SVG and for one with a byte order mark,
  declaration, comment and doctype in front. It returns null for GIF bytes, an HTML page containing an
  `<svg>`, other XML and `.svgz` bytes. The existing "refuses SVG" expectation is replaced.
- `iconExt("image/svg+xml")` is `svg`, and `toDataUrl` starts `data:image/svg+xml;base64,`.
- `iconOf` keeps the bytes unchanged, and accepts: a `viewBox` only, 24×24, a prefixed root, a plain
  doctype, an ASCII file declaring `iso-8859-1`, an external `<image href>`, and a file under 256 KB
  with one attribute over 64 KB.
- `iconOf` refuses, each with its own message and `code`: UTF-16; `iso-8859-1` with a non-ASCII byte;
  an unclosed tag; mismatched tags; an undefined entity; a second root; no `xmlns`; an internal
  subset; `<script>`; `onload`; `href="java&#10;script:…"`; and an SVG over 256 KB (the SVG size
  message, without being parsed).
- Raster size and type tests stay, with the new type message.

`test/project-export.test.ts`:

- **Round trip:** set an SVG icon, export, check the zip has `icon.svg` and the YAML names it, import
  into a second setup, and check the stored type and bytes are the same.
- The rejected-icon test uses GIF bytes in place of `<svg/>` and expects the new `type` note.
- A malformed SVG in a zip gives no icon, one note that says why, and a project that still imports.
- An oversized icon still gives the size note.

Existing suites that must pass: `test/files.test.ts` (unchanged), `test/user-guide.test.ts`,
`test/doc-links.test.ts`, `test/third-party-notices.test.ts`, and `npm run typecheck`.

By hand in the running app, since no test covers the renderer path:

- Before the change, choose a PNG over 256 KB and note whether the console reports a blocked `blob:`
  load. After it, the same file is accepted and scaled.
- Choose a square SVG, a wide one, one with only a `viewBox`, and a 24×24 one with and without a
  `viewBox`. Look at each on the project's card, the Settings tile, the side menu's avatar and list,
  the pipeline list, a pipeline's top bar, **New pipeline**, and **Import project**.
- Choose an SVG that links an external image. The icon shows and the Network tab has no request.

## Risks

- **Untrusted markup is now stored and exported.** The app is protected by showing it only through
  `<img>`; a later change that inlines it would undo that. Say so in a comment in `svg-icon.ts`.
- **`sax` isn't exactly Chromium's parser.** A file could pass the host and still not display (a
  repeated attribute is a likely case). The result is a missing picture, which **Remove icon** fixes.
  The `sax` behaviour described here is from knowledge of the library, not from running it, so build
  step 1 writes the tests first.
- **Some real logos will be refused**, mainly older Illustrator files with entities. The message says
  what to do.
- **The `blob:` fix changes other formats too.** It is the documented behaviour, but it would be new
  in practice, so check PNG, JPEG and WebP by hand.
- **The file is kept whole**, including comments and author details, and goes into project exports.
  The export's secret check doesn't read icons, now or before. The guide says this.
