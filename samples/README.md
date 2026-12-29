# Sample pipelines

Each file here is one sample: an ordinary Night Shift pipeline file (`nightShift: 3`, `pipelines:`, an
optional `connectors:`) plus a `sample:` block. The app lists them under Pipelines → New pipeline →
**Start from a sample**, `ns example list` shows them, and the website can list them from these files.

To add one: write `samples/<id>.yaml`, then run `npm run samples` (it bundles the files into
`src/core/samples.generated.ts`; a test fails when that is out of date). `npm test` checks every sample.

```yaml
nightShift: 3
sample:
  title: Folder summarizer
  summary: New files in a folder get a short summary, saved next to them if you like it.
  description: New files in a folder get a short summary; you choose whether to save it next to the file.
  team: everyone            # everyone | support | operations | development
  order: 10                 # gallery order
  version: 1                # whole number, 1 or more; see Versions below
  advanced: false           # true puts it under Advanced, last
  group: sdlc               # optional: shown under the group samples/groups/<group>.yaml
  inputs:
    - id: folder
      kind: folder          # connection | channel | repo | checkout | folder | text
      label: Folder to watch
      help: A folder on this PC or a shared drive.
connectors:
  - { id: summaries-folder, name: "Folder to summarize", type: folder, enabled: true, config: { dir: "${folder}" } }
pipelines:
  - id: folder-summarizer
    name: Folder summarizer
    ...
```

`summary` is one short sentence (100 characters at most) for the cards on the website. `description` is the
fuller text on the sample's own page.

## Versions

Every sample has a `sample.version` (a whole number, 1 or more). A pipeline added from a sample
remembers the version, and Pipelines shows **Update available** on it when a newer version ships, with
Upgrade (in place, reviewable and reversible) and New from latest.

**Raise the version whenever a change should reach pipelines that were made from the sample.**
`samples/versions.json` records each sample's version and a hash of what runs: the pipeline's triggers,
steps, lines, retries, `maxItems`, requirements and sub-pipelines, the sample's own `connectors`, and
`sample.inputs`. `npm run samples` fails with "raise sample.version" when one of those changed and the
version didn't, with "sample.version went down" when it was lowered, and otherwise rewrites
`versions.json` (commit it). A new sample is recorded as it is.

What isn't hashed, so editing it needs no raise: the `sample:` block's `title`, `summary`,
`description`, `team`, `order`, `advanced` and `group`, the pipeline's `name` and `description`, step and
trigger descriptions, customization notes, box positions, comments and formatting. Raise the version anyway when you want such
an edit to reach existing pipelines. Over-raising only costs users a notice.

Upgrade brings the pipeline to the new version (keeping its id, name, project, running state and
connections) and asks the owner about each thing they changed themselves, so write a change as a new version
of the whole sample, not a patch. Keep the ids of steps, triggers and sub-pipelines: a box with a new id is a
removed one and an added one, so the owner's changes to it can't be carried over setting by setting.

## Documentation

A sample or group can have documentation: `samples/docs/<id>.md`, with the sample's or group's id. The
app opens it from **Documentation** on its page (Pipelines → New pipeline → Start from a sample) and on
the canvas of pipelines made from it, and the website shows it on the sample's own page. `npm run samples` bundles it.

`samples/docs/sdlc.md` is the pattern to follow. Write for someone deciding whether to use the sample,
then setting it up, with these sections (leave out any that has nothing to say):

- **What you get**: the result, who it suits, and what it doesn't do.
- **How it works**: what happens to one item from start to finish, step by step.
- **Labels**, channels, folders or other things it changes: who adds and removes each, and when.
- **When it asks you**: each question, and what each answer does.
- **Set it up**: what to prepare, in order, and a safe first run.
- **Change it**: the settings and steps people most often change.

Use `##` headings, no title (the page has one), and the Markdown the user guide uses. Link only to full
web addresses.

**Drawings.** A drawing goes above the documentation. It is code, in `src/shared/`, listed in
`src/shared/sample-diagrams.ts` under the sample's or group's id, and is drawn from the sample files. The
SDLC one (`src/shared/sdlc-diagram.ts`) reads the labels, their colors and the review holds from the
pipelines; the words in its boxes are written there, each box naming the steps it stands for.
`test/sample-docs.test.ts` fails when a step is in no box, a box names a step that is gone, or a label
change isn't shown. A drawing that lists its `labels` also gets them shown as colored pills wherever the
documentation's tables have them as code. When you change an SDLC pipeline, update its boxes and `samples/docs/sdlc.md` in the
same change, also when only what a step does has changed, which no test can see.

## Rules

- The sample's id is its file name, and equals `pipelines[0].id`. One pipeline per file; its `name` is the sample's title.
- **Inputs** (the questions), each with `id`, `kind`, `label`, `help`, and optionally `optional`:
  - `connection`: `types: [slack]`, or `codeHost: true` (GitHub or Azure DevOps). The answer is an existing connection's id.
  - `channel`: `connection: <input id>` naming a Slack or Discord connection input, whose channels are offered by name. The answer is `#name` or a channel id.
  - `optional: true`: may be left empty. A setting that is only its `${id}` is then left out of the pipeline.
  - `repo`: `connection: <input id>` and `access: read|branch|push|pr|merge`, the access the pipeline needs. The answer is `owner/name`.
  - `checkout`: `repo: <input id>`. The answer is the absolute path of that repo's local checkout. It goes into the project beside the repo, so it need not appear in the pipeline.
  - `folder`: the absolute path of an existing folder.
  - `text`: may have a `default`.
  - An input with a `default` isn't asked in the New pipeline wizard: the pipeline starts with the default, and is changed on the pipeline before it starts. Two samples' inputs of the same kind with the same `label` (and, for a connection, the same types; for a channel, repo or checkout, the same input they refer to) are asked once when both are added together, so give inputs that mean the same thing the same label.
- **Placeholders** are written `${input-id}`. They are filled in on the parsed document, in string values only, so paths and colons need no escaping. A string that is exactly `${x}` becomes the answer itself. Inside a flow mapping (`{ a: b }`), quote a value that has a placeholder. They avoid `{{x}}`, which is the item-field template.
- Every `${x}` names a declared input, and every input is used (a checkout is used by the project). Nothing is hard-coded: every connection, repo, channel and `repo:` search term comes from an input or from the sample's own `connectors:`. A step's repo may also be the item's own, `{{data.repo}}` (or, for a workspace, left out), so prompts and tool inputs work in whatever repo the trigger searches. Connections the sample makes get ids that aren't taken, with every reference rewritten.
- **What it needs** is worked out from the pipeline: an AI step needs an AI provider, a `connection` input a connection of that type, a `folder` input a folder, a git workspace a repo with its checkout.
- **Requirements.** A pipeline may have a `requirements:` list of what it needs set up on its code host: `{ connector, label | issueType, repo?, color?, description? }` (see the user guide's "Requirements" section). Night Shift also works labels out from the searches and steps, so list one only to give a label a `color` (six hex digits) and `description` for Setup to create it with. **Declare every label and issue type the sample uses, each with a `description` of at most 100 characters**: the sample page's Requirements lists them with that text, and `test/sample-requirements.test.ts` fails when one is missing. A label named by a text input is written `"${label}"` and listed with its default.
- **Describe every trigger and step**, in 60 to 500 characters, with no `${…}` placeholder (the drawing shows the file as written, so say "the repo", not `${repo}`): it is what the hover tip on the sample page and the canvas shows. `test/samples.test.ts` checks it.
- **Every action has an Ask me before it, on every path.** `test/samples.test.ts` walks the graph and fails otherwise. Writing a file into a watched folder counts as an action. The exceptions are listed in that test (`UNATTENDED`): Folder organizer, Status chatbot (it only reads Night Shift's own work and replies to whoever asked, with 👀 on the question meanwhile), and the SDLC set (`sdlc-*`), which is held by labels instead (SDLC 5 Release announcements by publishing the release).
- Prompts treat outside text as data. Leave `untrusted` unset, so public repos skip items from strangers.
- Give every trigger and step `x` and `y`, so the canvas is tidy.
- Quote a `help` or `description` that has `: ` or ` #` in it; YAML would read them as syntax.

## Groups

Samples that work together can be shown as a group: `samples/groups/<id>.yaml` holds its `title`,
`summary`, `description`, `team` and `guide` (Markdown: how the samples work together and what to add first),
and each member sample says `group: <id>` in its `sample:` block. Members are listed in their
`order`. A group needs at least two members, and a sample's group must have a file. The wizard shows a
group as a guide page; its samples are still added one by one. `npm run samples` bundles the group
files too; `example.groups` returns them.

```yaml
title: "SDLC: issue to merged PR"
summary: A GitHub issue goes from triage to a merged pull request, handed on by its labels.
description: Five pipelines that take a GitHub issue from triage to a merged pull request.
team: development
guide: |
  Each pipeline handles one stage …
```

`test/e2e-samples.test.ts` runs the samples against fakes (a fake Slack and AI, Freshdesk and GitHub over local fakes): add a case there for a new one.
