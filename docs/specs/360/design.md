# Design for #360: Support SVG icons

No new screens, buttons or labels. **Choose icon…** and **Remove icon** stay as they are.

## Settings → Projects → a project → Settings

| State | What it shows |
| --- | --- |
| No icon | The project's initials, as now |
| SVG chosen | The SVG in the 48×48 tile, whole and centred. It applies at once, without **Save** |
| Another image chosen | As now: scaled to fit 256×256 and saved as a PNG |
| File refused | The message from spec.md, where icon errors show today. The old icon stays |

The file picker already offers SVG files (`accept="image/*"`).

## Everywhere else the icon shows

An SVG is fitted whole, with its proportions kept, in all of these:

- the project's card;
- the **Project** avatar in the side menu, and the list it opens;
- the project's heading in the pipeline list on **Pipelines** and Home;
- the project's name on a pipeline's canvas;
- the project choice in **New pipeline**;
- the **Project** step of **Import project**.

A wide or tall logo has empty space beside it, showing the tile's background. Dark logos on a
transparent background can be hard to see in a dark theme, as with a transparent PNG.

## Import project

On the **File** step, an icon that can't be used gives one of these notes, and the project still
imports:

- The icon in the file isn't a PNG, JPEG, WebP or SVG image, so it was left out.
- The icon in the file is too big (the most is 256 KB), so it was left out.
- The icon in the file was left out. The SVG is damaged: it isn't valid XML (line 3). Export it again
  and try again. *(or another SVG message)*

## Command line

```
project icon <id> <image file> | <id> --clear  Set the project's icon (PNG, JPEG, WebP or SVG, up to 256 KB) or remove it
```

## Changes to docs/USER-GUIDE.md

1. **The Icon paragraph** (about line 3196). Replace the text on **Choose icon…** with:

   > **Choose icon…** picks an image. An SVG of up to 256 KB is kept as it is, so it stays sharp at any
   > size; any other image is scaled to fit 256×256 and saved as a PNG. From the command line,
   > `ns project icon <id> <file>` takes a PNG, JPEG, WebP or SVG of up to 256 KB and keeps it as it is.
   > An SVG must be a standalone file saved as UTF-8. One with scripts or its own entities is refused,
   > and anything it links to, such as a web font or another image, isn't loaded. The whole SVG goes
   > into the project's export, including any comments or author details in it.

   The sentences on **Remove icon**, applying at once and where the icon shows stay.
2. **Importing, step 1 File** (about line 3448): "for example an icon that isn't a PNG, JPEG, WebP or
   SVG image, or an SVG that is damaged".
3. **The `ns project icon` example** (about line 3961): "(PNG, JPEG, WebP or SVG, up to 256 KB)".

## Changes to docs/SPEC.md

In **Project zip and icon** (about lines 1111 to 1129):

- The zip entry is `icon.png|jpg|webp|svg`.
- The host accepts PNG, JPEG and WebP by magic bytes, and SVG by its root element, up to 256 KB. An
  SVG must also pass `src/core/svg-icon.ts`: UTF-8, well-formed, SVG namespace, no internal DTD
  subset, no scripts.
- The app sends an SVG unchanged, and scales other images to fit 256×256 as PNG.
- SVG icons are shown only through `<img>` with a `data:` URL, never inlined. That is what stops
  scripts and external loads; the host's check is not a sanitizer.
