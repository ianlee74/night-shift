# Intent for #360: Support SVG icons

This is the intent comment on the issue, with its open questions settled. Nobody had answered them
when this spec was written, so the answers below are the spec's defaults, not owner decisions. The
owner can change any of them by reviewing the spec PR.

## Summary

Let people use an SVG file as a project's icon. Today only PNG, JPEG and WebP are accepted.

## Type and rationale

Feature. The code, CLI help and user guide all deliberately limit icons to PNG, JPEG and WebP. It
follows #227, which added project icons; #287 later showed them on the Pipelines page.

## Problem

Logos are often SVG, and users now have to convert them first.

- **Settings → Choose icon…** lets you pick an SVG, but the host refuses it: "An icon must be a
  PNG, JPEG or WebP image."
- The app is meant to turn any picked image into a 256×256 PNG first. It loads the image from a
  `blob:` URL, which the page's Content-Security-Policy (`img-src 'self' data:`) doesn't allow. That
  load is probably blocked, so scaling is probably skipped for every format. This comes from reading
  the code; it hasn't been confirmed in the running app.
- `ns project icon` and project zip import use the same host check, so they refuse SVG too.

## What is wanted

- Choosing a valid SVG in a project's Settings sets the icon, and it shows wherever project icons
  appear.
- SVGs with only a `viewBox`, or a small size such as 24×24, fill the icon area sensibly.
- An SVG icon survives project export and import.
- Scripts and external references in an SVG never run or load.
- Non-image or malformed files still get a clear error. PNG, JPEG and WebP still work.
- The guide, SPEC and CLI help name the formats accepted.

## Open questions, settled by default

1. **Store the SVG or convert it to PNG?** Store the SVG. It stays sharp at any size, and the host,
   which also serves the CLI and zip import, has no image conversion in the icon path.
2. **Must `ns project icon` and zip import accept SVG?** Yes, with the same check as the app.
3. **Is the blocked `blob:` load confirmed?** Not yet. The build confirms it in the running app
   first, and reads the image as a `data:` URL either way, which the policy already allows.
