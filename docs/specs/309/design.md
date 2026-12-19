# Design for #309: Setup leaves out item-field names

There are no new screens, controls or labels. The **Setup…** dialog ("<pipeline>: setup") shows
fewer rows.

## States

- **Table rows.** A label or issue type whose name holds an item field (`{{type}}`,
  `{{data.kind}}`) has no row. For *SDLC 1 Intent (triage)* the table lists the seven declared
  labels and nothing else. Before, it also showed Kind "Issue type", Name `{{type}}`, Used by
  "Set the type", Status "? Can't tell".
- **? Can't tell** now appears only on rows whose **Where** says "Can't tell which repo". Its hover
  text is always "The repo isn't known ahead of time". The "Worked out from each item (…)" text is
  gone.
- **Empty state.** If a pipeline's only names held item fields, the dialog says "This pipeline
  needs nothing set up on a code host."
- **Script, Create missing labels…, Check again, the canvas notice:** unchanged. They never
  included these names.

## docs/USER-GUIDE.md changes

- `#### Setup`: the **Can't tell** status bullet now reads "? **Can't tell**: the repo comes from
  an item field or isn't known, so it can't be checked ahead of time." Add a sentence saying that a
  label or issue type named from an item field (`{{type}}`) isn't listed, because it is only known
  per item.
- "Requirements: what a pipeline needs set up": the **Can't tell.** paragraph becomes
  **Item fields.** Such names are left out (never listed, checked or created), and the
  `requirements` key can list the values they take if you want them checked.
