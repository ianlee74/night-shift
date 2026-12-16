# Design for #300

## Sample page (New pipeline → Choose, a sample picked)

```
SDLC 2 Spec and plan                                           [Add to cart]
Software Development · part of SDLC: issue to merged PR
Step 2 of the SDLC set. …
Needs: ✓ An AI provider  ○ A GitHub connection  ✓ A repo with its local checkout  ○ Labels on the repo

What it does, step by step
┌──────────────────────────────────────────────────── [Expand] [Hide] ┐
│  (the drawing, at least 60% size; grab cursor when it overflows)    │
│   hover a box → its description                                     │
└─────────────────────────────────────────────────────────────────────┘
Drag the drawing to see the rest.

Requirements
Gather these before you add it.
Connections
  • GitHub connection (GitHub): The GitHub connection that reads the issues and works on their pull requests.
  • An AI provider: Its AI steps: Build, close or wait?, Write the spec.
Where it works
  • Repo: The repo whose issues it works on, as owner/name. … The connection's account needs to push branches and open pull requests on it.
  • Local checkout: Where the repo is checked out on this computer. …
Labels on the repo
  • stage:intent-ready: Issues ready for a spec (SDLC 2 picks them up)
  • sdlc:running: An SDLC pipeline is working on the issue right now
  • …
  Setup… on the pipeline's canvas checks these after it's made and can create the missing labels.
```

States:

- **Drawing fits:** no grab cursor and no "Drag the drawing to see the rest." note.
- **Drawing overflows:** grab cursor, grabbing while dragging, and the note. The box can take
  focus, and the arrow keys move the drawing.
- **Hidden:** only the **Show** button is left, as in Preview today.
- **Sample with a default setting** (Issue to PR): the labels list shows
  "`ready`: Night Shift builds issues with this label (the default; it's the **Label that starts
  it** setting)", then:

  ```
  Settings with a default
    • Label that starts it: ready. Open issues with this label are built.
  Not asked: it starts as the sample has it; change it on the pipeline before you start it.
  ```

- **Sample with nothing to gather:** "Nothing: it can be added as it is."
- **More than one code-host connection:** the heading reads **Labels on the repo (GitHub
  connection)**, with one list per connection. **Issue types** is shown only when there are some.

Removed: the step pills, "And N more.", **See it drawn** / **Hide the drawing**, the **Preview**
heading on this page, and **What setting it up asks**.

## Preview elsewhere (Set up, and Details / Review beside Start empty, Copy, Import)

- The same drag, arrow keys and hover tooltips.
- The scaling is as today: it fits the width, with no 60% floor. A pipeline taller than 520 px can
  now be dragged up and down.
- The heading **Preview** stays, with **Expand** / **Shrink** and **Hide** / **Show**.
- "Too small to read here: Expand it, or look it over on its canvas after it's made." stays for
  very small scales. **Drag the drawing to see the rest.** shows when the drawing overflows.

## Canvas tooltips

- Hovering a box's title area shows its description. Without one, it shows text made from its
  settings, for example "Watches github for items matching: repo:org/app label:ready is:open.
  Checks every 5 minutes."
- **TriggerInspector** gets **Description** with the help text "Shown when you hover over the
  trigger on the canvas."

## Wizards (New pipeline, connector guides, Slack guide)

```
Pipelines › New pipeline
⛓ New pipeline
[1. Project][2. Start][3. Choose]…
…
[← Back] [Cancel]                                 3 in the cart  [Next: set up 3 pipelines]
```

- The ✕ at the top right is gone. **Cancel** sits after **← Back**, or first on the first step.
- Its hover text is "Close without finishing. Anything already saved stays."
- The breadcrumb link and Esc still close the wizard, as before.
- Import a project (a dialog) is unchanged.

## Pipeline canvas notice

There is no new UI. The existing notice, "⚠ This pipeline needs 2 labels that owner/repo doesn't
have. Setup… · Dismiss", now appears whenever a **Not reviewed** pipeline is opened and something
is missing.

## docs/USER-GUIDE.md changes

- **Making a pipeline** intro (around line 471): "so ✕, Esc or **← Back** loses nothing" becomes
  "so **Cancel**, Esc or **← Back** loses nothing". Add that **Cancel** sits at the bottom beside
  **← Back** in every guided setup.
- **Step 3**, the Preview sentence (around line 485): keep "shrinks to fit, hides labels when it
  is too small to read". Add that a drawing taller than the box can be dragged (or moved with the
  arrow keys) to see the rest, and that hovering a step shows its description. The same goes for
  **Set up**'s Preview (around line 544).
- **Choose, a sample's page** (around lines 510–513): replace "its steps in order (AI steps marked),
  **See it drawn**, and **What setting it up asks**" with **What it does, step by step** (the
  drawing, open straight away and never below 60% size, draggable, with a description on hover
  for every trigger and step) and **Requirements**. Describe **Connections**, **Where it works** (with the access needed),
  **Labels on the repo** / **Issue types** (each with what it's for), and **Settings with a
  default**.
- **After Start and after an import** (around lines 943–946): it is now also checked every time a
  **Not reviewed** pipeline's canvas opens, so each pipeline from a multi-sample create shows the
  notice. It stops after **Mark reviewed**. **Dismiss** hides it until the canvas is next opened.
- **Step kinds** intro (around line 1294) and the trigger section: triggers can have a
  **Description** (`description`, up to 500 characters) too, shown on hover. AI doesn't write one
  for triggers. Without a description, the canvas shows text made from the settings.
- Connector-guide sections that mention closing the guide: say **Cancel**.
