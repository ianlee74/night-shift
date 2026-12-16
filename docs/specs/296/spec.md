---
issue: 296
type: Feature
risk: low
files_touched:
  - src/renderer/styles.css
  - src/renderer/pages/home/home.css
  - test/pipeline-group-heading.test.ts
  - docs/USER-GUIDE.md
---

# Spec for #296: Pipeline lists formatting updates

## Goal

In the grouped pipeline list on Home and on Pipelines, each project's heading row reads as a
section title: it sits on its own shaded band across the full table width, and its icon and name
are larger than the pipeline names under it.

## Scope

- A new theme token `--group-band` in `src/renderer/styles.css`, defined in all three theme blocks
  (dark `:root`, `:root[data-theme="light"]`, and the `prefers-color-scheme: light` block for
  `data-theme="system"`).
- `src/renderer/pages/home/home.css`:
  - `.ov-rows .ov-group th`: `background: var(--group-band)`, a top border so the band has a clear
    edge, font size 16px, padding re-balanced for a band (vertical centring instead of the
    18px top / 6px bottom spacing that was there to separate unshaded groups).
  - `.ov-group-name`: keeps `vertical-align: middle`.
  - A new group-scoped rule `.ov-rows .ov-group .proj-icon`: 24px square, initials at 11px,
    `vertical-align: middle`, a little more right margin, slightly larger corner radius.
- A source-level test for the CSS rules and the token.
- `docs/USER-GUIDE.md`: the two pipeline-list paragraphs say the heading is shaded.

## Non-goals

- No markup change in `PipelineRows.tsx` or `project-avatar.tsx`; the existing `ov-group`,
  `ov-group-name` and `proj-icon` classes are the hooks.
- The shared `.proj-icon` rule in `project-note.css` stays 16px; no other place that shows a
  project icon changes.
- The "· N pipelines" count is unchanged (12px, dim).
- The column header row, pipeline rows, hover and pulse colours, and the ungrouped view are
  unchanged.
- No sticky headings, collapsing groups or click behaviour on headings.

## Behaviour

| | Before | After |
|---|---|---|
| Heading background | none (panel) | `var(--group-band)` across all 8 columns |
| Heading top edge | none | `1px solid var(--border)` (bottom border already comes from `.ov-rows th`) |
| Project name | 13px, weight 600, `--text` | 16px, weight 600, `--text` |
| Project icon | 16×16, initials 8px | 24×24, initials 11px, radius 6px, right margin 8px |
| Count "· N pipelines" | 12px dim | unchanged |
| Padding | `18px 10px 6px` | `10px` all round |
| Hover / click | none | none (the heading is not `.ov-row`) |

Token values:

| Theme | `--group-band` | Hover (`--raised`), for contrast |
|---|---|---|
| Dark | `#272d41` (panel `#191d27` with about 12% of the accent) | `#212634` |
| Light, and follow-Windows light | `#e4eafc` (white with a faint accent tint) | `#e9ecf2` |

The band is a cool accent tint while hover is a neutral grey, so a heading never looks hovered.
The implementer may nudge the hex values after looking at both themes, as long as the band stays
distinguishable from both `--panel` and `--raised` and the heading text keeps readable contrast
(`--text` on the band ≥ 4.5:1; both proposed values are far above that).

The "No project" heading uses the same row and gets the same band and name size; it has no icon,
as today.

## Edge cases

- **Ungrouped view** (one project chosen, or no projects): no `tr.ov-group` is rendered, so nothing
  changes.
- **Only "No project" rows** while all projects are shown: today the list isn't grouped then (the
  `project.id === null` check in `PipelineRows`); unchanged.
- **Uploaded image icon**: `.proj-avatar-img` fills the span, so it grows to 24px with it; the
  image keeps the inherited radius.
- **Long project names**: the heading is one `th` spanning the table; the name wraps as before.
- **Theme switch at runtime**: the token is defined in every theme block, so the band follows the
  theme like other tokens.
- **Pulse/flash on rows**: only `.ov-row` pulses; the heading never flashes.
- **First group right under the column headers**: the top border meets the header row's bottom
  border; with `border-collapse: collapse` they merge into one line.

## Tests

New `test/pipeline-group-heading.test.ts` (reads the CSS as text, like `test/theme-tokens.test.ts`):

1. `--group-band:` appears in `src/renderer/styles.css` exactly as many times as `--raised:` (3).
2. The `.ov-rows .ov-group th` rule in `home.css` uses `var(--group-band)`, does not use
   `var(--raised)`, and sets a `font-size` larger than 14px.
3. A `.ov-rows .ov-group .proj-icon` rule exists in `home.css` with `width: 24px` and
   `height: 24px`.
4. The shared `.proj-icon` rule in `src/renderer/pages/home/project-note.css` still sets
   `width: 16px` (other avatars are untouched).

Existing tests that must keep passing: `test/pipeline-row-counts.test.ts` (`ov-group` still in
`PipelineRows.tsx`), `test/project-row-icon.test.ts` (`class="proj-icon"`), `test/user-guide.test.ts`,
`test/doc-links.test.ts`. `npm run typecheck` and `npm test` must pass.

Manual check: `npm run dev`, Home and Pipelines with All projects and two or more projects plus an
unassigned pipeline, in dark, light and follow-Windows themes: band visible, distinct from a
hovered row, name and icon larger than pipeline names, heading not clickable; then pick one project
in the side menu and confirm no headings appear.

## Risks

- **Colour taste** (main risk): the exact shade is a judgement call the issue left open; a band too
  close to `--raised` would look like a hovered row, too strong would be heavy. Mitigated by a
  distinct hue and documented values that are easy to tweak in one place.
- **Forgetting a theme block**: a missing value in the follow-Windows light block would show the
  dark band in light mode. Test 1 catches it.
- **Leaking the icon size**: enlarging `.proj-icon` globally would change other avatars. The rule is
  scoped to `.ov-rows .ov-group`; test 4 guards the shared rule.
- Low overall: CSS and docs only, no behaviour or data changes.
