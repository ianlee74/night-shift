# Bundled skills

Skills here ship with the app (installed under resources\skills) and are offered to Claude Code runs by the workers that use them.

## night-shift-pipeline

Designs a pipeline by conversation and writes a pipeline file (`<id>.night-shift.yml`) for `ns pipeline import` or Pipelines → Import. Its `reference/catalog.md` is generated from the app's modules; after changing a module's settings, run `npm run skill:catalog` (a test fails while it's out of date).

To use it in Claude Code, link it into your personal skills folder (PowerShell, from this folder):

```powershell
New-Item -ItemType Junction -Path "$HOME\.claude\skills\night-shift-pipeline" -Target "$PWD\night-shift-pipeline"
```

Then ask Claude Code to "design a Night Shift pipeline". With the app running it reads the live module list through `ns`; without it, it uses the catalog.
