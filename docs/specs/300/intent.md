# Intent for #300: Pipeline sample documentation changes

This is the intent comment on the issue, with its open questions settled. Nobody had answered them
when this spec was written, so each one is settled with the default given in the assessment notes.
The owner can change any of them by reviewing the spec PR.

## Summary

Rework the sample page in **New pipeline → Choose** and the wizard around it:

- Show the pipeline drawing in place of the step pills. It is open by default and can be dragged.
- Give each step and trigger a hover tooltip.
- Rename "What setting it up asks" to **Requirements**, and list every connection detail the user
  must gather first: the connections, the repo and the access it needs, the checkout or folder, an
  AI provider, and the GitHub labels and issue types, each with what it is for.
- Replace the wizard's ✕ with a clear **Cancel** button.
- Every newly added pipeline flags missing setup requirements when it is opened, not just the
  first one.

## Type and rationale

Feature. Most of it improves an existing UI. The missing-setup notice is partly a bug, but it is
part of the same request.

## Problem

- `SamplePage` (`SampleChooser.tsx`) shows step pills that do nothing, and a **See it drawn**
  toggle that starts hidden. `Preview` shrinks the drawing to fit the width (the bottom is cut
  off at 520 px) or expands it, but it can't be dragged. Its canvas has `pointer-events: none`,
  so the step descriptions that the full canvas shows on hover never appear in it. Triggers have
  no description at all.
- "What setting it up asks" lists only input labels. It doesn't say which connections, labels or
  issue types are needed, or why.
- `WizardShell` (`settings/wizard/Frame.tsx`) has a ✕ in the top right that users don't notice.
- **Notice bug repro:** add several samples from the cart, then open each new pipeline. Only the
  first one shows the setup notice. **Cause:** `Pipelines.tsx` keeps a single `fresh` id, and
  `Canvas` gets `check={fresh === open}`, so only the pipeline opened right after creation runs
  `checkNeeds()`.

**Reading of "keep it expanded by default":** the drawing is open, shown in fit view at a
readable size, the moment the sample's page opens, with no toggle to reveal it. The Preview's
**Expand** / **Shrink** (wider) and **Hide** / **Show** buttons stay, for anyone who wants them.

## Open questions, settled

1. **Does removing the ✕ apply to every `WizardShell`?** Yes. The ✕ goes from `WizardShell`, so
   the connector guides, the Slack guide and New pipeline all change together. Each one gets a
   **Cancel** button in its bottom button row instead.
2. **Where do the step descriptions come from?** From the `description` fields in
   `samples/*.yaml`. Every sample step already has one, and the short ones are expanded so every
   step says in detail what it does. Triggers get a new optional `description` field, and
   every sample trigger gets one. Any box without a description, such as in a user's own pipeline
   or an AI step not described yet, shows a tooltip generated from its settings.
3. **Should Requirements reuse `pipeline.requirements`?** Yes. The host works out the sample's
   labels and issue types with the same `requirementsOf` that **Setup…** uses, before import, and
   takes each one's purpose from a declared `requirements:` entry. Every label and issue type a
   sample uses gets a declared entry with a description, and a test enforces this.
4. **Should the notice show on every open while Not reviewed, or only the first time?** On every
   open while the pipeline is **Not reviewed**, plus the existing just-made case (file imports
   aren't marked Not reviewed). It stops once **Mark reviewed** is pressed or nothing is missing.

## Acceptance

- The sample page shows the drawing straight away, with no pills. The drawing can be dragged to
  reach parts cut off on the right or at the bottom.
- Hovering any trigger or step shows a detailed description.
- A **Requirements** section lists connections, where it works (with the access needed), the AI
  provider, labels and issue types, and settings that have a default, each with its purpose.
- The wizard has a **Cancel** button and the ✕ is gone. Tests cover it.
- Opening any newly added pipeline that is missing requirements shows the setup notice.
- The user guide is updated, and typecheck and tests pass.
