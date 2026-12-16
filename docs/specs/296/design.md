# Design for #296: Pipeline lists formatting updates

## Where

The pipeline list (`PipelineRows`) on **Home** (the **Pipelines** card) and on the **Pipelines**
page, only while all projects are shown and the list is grouped.

## Before

```
│ Pipeline            Last hour  In flight  Needs you  Today  …   │
│                                                                 │
│ [AC] Acme · 2 pipelines            ← 13px, no background        │
│ ● Triage                                                        │
│ ● Release notes                                                 │
│                                                                 │
│ No project · 1 pipeline                                         │
│ ● Scratch                                                       │
```

## After

```
│ Pipeline            Last hour  In flight  Needs you  Today  …   │
├─────────────────────────────────────────────────────────────────┤
┃▓[ AC ] Acme · 2 pipelines▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓│ ← accent edge, band, 16px name, 24px icon
├─────────────────────────────────────────────────────────────────┤
│ ● Triage                                                        │ ← 14px, unchanged
│ ● Release notes                                                 │
├─────────────────────────────────────────────────────────────────┤
┃▓No project · 1 pipeline▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓│
├─────────────────────────────────────────────────────────────────┤
│ ● Scratch                                                       │
```

## States

| State | Heading looks |
|---|---|
| All projects, grouped (dark theme) | band `#303852`, 3px accent edge on the left, name 16px `--text`, icon 24px |
| All projects, grouped (light / follow-Windows light) | band `#dce4fa`, same edge and sizes |
| Pointer over a heading | unchanged: no hover colour, default cursor, no click |
| Pointer over a pipeline row | row turns `--raised`, darker/greyer than the band and with no accent edge |
| Project with an uploaded icon | image fills the 24px rounded square |
| Project with no icon | initials, 11px, in the 24px square |
| **No project** heading | same band and name size, no icon |
| One project chosen, or no projects | no headings at all; list unchanged |

## Labels

No label changes. The heading still shows the project's name (or **No project**) and
"· N pipeline" / "· N pipelines".

## docs/USER-GUIDE.md

- Home, **Pipelines** bullet (around line 260): change "a heading with the project's icon (or
  initials), its name and how many pipelines it has" to "a shaded heading with the project's icon
  (or initials) and name, larger than the pipeline names, and how many pipelines it has".
- Pipelines page paragraph (around line 458): change "each project has a heading with its icon (or
  its initials when it has none), its name and its number of pipelines" to "each project has a
  shaded heading with its icon (or its initials when it has none) and its name, larger than the
  pipeline names below, and its number of pipelines".
