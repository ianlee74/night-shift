---
issue: 350
type: Feature
risk: low
files_touched:
  - src/host/engine-commands.ts
  - src/host/assistant.ts
  - src/renderer/assistant/ResearchSummary.tsx
  - src/renderer/assistant/Assistant.tsx
  - src/renderer/assistant/assistant.css
  - test/assistant.test.ts
  - test/research-summary.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
---

# Spec for #350: Work item research

## Goal

A research conversation starts with a card that says which work item it is about and links to the
item and to its source ticket, so it can be traced back later from **History**.

## Scope

1. `work.research-data` also returns the item's source reference, worked out by the existing `itemRef`.
2. A new conversation entry kind, `research`, holds a snapshot of the item.
3. `/research` adds that entry just before it asks the AI. The **Research** button runs `/research N`,
   so it gets the card too.
4. The research prompt tells the AI not to repeat what the card shows.
5. The user guide and `docs/SPEC.md` describe the card.

## Non-goals

- History's list and conversation titles don't change (a title is still the first line typed).
- Conversations saved before this change don't gain a card.
- No parent feature lookup, and no new AI or connector call.
- `/explain`, `/analyze` and plain questions about an item get no card.
- Links in AI answers stay unclickable: `Markdown.tsx` doesn't change.
- The card isn't added to the AI's history (the turns sent with follow-up questions).

## Behaviour

### Host: `work.research-data`

`item` gets `ref: ItemRef | null`, next to `origin`:

```ts
ref: w.origin_connector ? itemRef({ connector: w.origin_connector, ref: w.origin_ref, url: w.origin_url, data: safeJson(w.origin_data) }) : null,
```

It is worked out on the host because `originData` is cut to 4000 characters and may no longer parse.

### The snapshot

`src/renderer/assistant/ResearchSummary.tsx` exports a pure function and a component.

```ts
export interface ResearchInfo {
  work: number;
  title: string;
  /** The pipeline's name at the time. */
  pipeline: string;
  /** The stage id at the time, e.g. "needs_you". */
  stage: string;
  at: number;
  /** Where the item came from; left out when there is nothing useful to show. */
  source?: { text: string; url?: string };
}
export function researchSummary(id: number, item: ResearchItem, pipelineName: string, at: number): ResearchInfo;
```

`ResearchItem` is the part of `work.research-data`'s `item` it reads: `title`, `stage`, `origin` and
`ref`. The rules for `source`; the first row that matches applies:

| Item | `text` | `url` |
|---|---|---|
| No origin connector, or no origin ref | no `source` | |
| Made-up ref: `test-…`, or a scheduled run's `<trigger>@<ms>` or `<trigger>@<ms>#<n>` | with an http(s) URL, `Open the source`; otherwise no `source` | the URL |
| `ref` is set and `ref.full` contains `ref.label` | `ref.full`, e.g. `ianlee74/night-shift#350` | the URL, if http(s) |
| `ref` is set and `ref.full` doesn't contain the label | `ref.label`, e.g. `#350` for the ref `350` | the URL, if http(s) |
| `ref` is null (no number or tag) | the raw `origin.ref` | the URL, if http(s) |

The made-up refs are matched by `/^test-/` and `/@\d{13}(#\d+)?$/`. They must be checked before `ref`:
`itemRef` reads `daily@1700000000000#0` as `#0`, which isn't a ticket number.

A URL counts only when it matches `/^https?:\/\//i`. Anything else is dropped, and the text shows
without a link. The full ref is used, not only `#350`, so the card names the repo and its number
can't be mistaken for the work item's.

### The entry

The `Entry` union gets `{ kind: "research"; info: ResearchInfo }`. It is plain data, so
`assistant.session-save` stores it and `assistant.session` returns it with no host change.

`askAi` takes an optional `about?: ResearchInfo`. After its "still answering" check, and right before
it adds the `thinking` entry, it adds the `research` entry. That way:

- the card and the answer always land in the same conversation, because nothing is awaited between
  adding the card and capturing `session.current`;
- a refused question (the AI is still answering another one) leaves no stray card;
- a failed call leaves the card, because errors are added as separate entries.

The research branch of `runSkill` builds `about` with `researchSummary(t.id, w, name, Date.now())`.

### Rendering

`EntryView` renders the `research` case with `<ResearchSummary info={e.info} onWork={onWork} />`.
See design.md for the layout and labels.

- **Work item link:** a `link` button that calls the existing `onWork(id)`, which opens the item in Work.
- **Source link:** `<a href target="_blank" rel="noreferrer">`, as the Work panel does. The main
  process's window-open handler opens it in the default browser.

### Prompt

The `research` skill's prompt in `src/host/assistant.ts` keeps "Start with one line: where it is now
and why." and then gains: "The owner already sees the item's number, title, pipeline and source link
above your answer, so don't repeat them as a heading."

## Edge cases

- **`/research` with no id and no open item, or an unknown id:** the same error note as today, no card.
- **No AI provider set up:** the same notice as today, no card, because nothing is looked up.
- **The AI call fails** (budget, usage limit, network): the card, then the error note.
- **The source issue can't be read by its connection:** the card still shows; it uses stored data only.
- **The pipeline was deleted:** its id shows in place of its name, as in today's question text.
- **An unknown stage id:** shown as it is.
- **Two researches in one conversation:** each gets its own card above its answer.
- **The item moves on later:** the card keeps the old pipeline and stage and says when they were
  true. The link opens the item as it is now.
- **A long title or ref:** wraps inside the panel.
- **A title or URL containing a secret-shaped value:** saved as `[secret]`, like all saved entries. A
  link with such a value in it may stop working after reopening.
- **A `research` entry with no `info`** (a damaged save): renders nothing, and doesn't break the panel.

## Tests that prove it

`test/assistant.test.ts`:

- `work.research-data` returns `item.ref` for:
  - an issue with `data.number` and a URL (`label` `#350`, `full`, `url`);
  - an item with the ref `r1`, a `data.number` and `data` over 4000 characters: the label is still the
    number, so it doesn't depend on the cut `originData`;
  - a release (`data.kind: "release"`, `tag`): `label` is the tag;
  - a ref with no number (`r1`): null;
  - an item with an empty connector: null.
- A `research` entry saved with `assistant.session-save` comes back unchanged from
  `assistant.session`, and the title is still the typed `/research 12`.
- The prompt sent for the `research` skill contains "don't repeat them as a heading".

`test/research-summary.test.ts` (new):

- `researchSummary`: one case per row of the source table, including `daily@1700000000000#0` with and
  without a URL, `test-1a2b3c4d`, and `javascript:` and `file:` URLs (text, no `url`).
- `ResearchSummary`, with `renderToStaticMarkup` as in `test/report-button.test.ts`:
  - with a source URL: the work item button, the title, the pipeline, the stage's label, and one `<a>`
    with the right `href`, `target="_blank"` and `rel="noreferrer"`;
  - with a source and no URL: the text and no `<a>`;
  - with no source: no "Source" row and no `<a>`;
  - with no `info`: an empty string.

By hand, since no test renders the whole panel: the order of card and answer, both links, reopening
from **History**, and the card staying when the AI call fails (see plan.md).

`npm run typecheck` and `npm test` pass, including `test/user-guide.test.ts` and `test/doc-links.test.ts`.

## Risks

- **Meaning of "feature ticket":** it is taken as the item's source, not a parent feature. If the
  owner meant a parent, the card needs another lookup. Settle this in the spec review.
- **External links:** source URLs come from connectors. Only http(s) URLs become links, and React
  escapes the text.
- **Made-up refs:** the patterns for scheduled and test refs copy the formats in
  `src/core/engine.ts`. If those change, the card could show a meaningless ref.
- **Switching conversation at once:** `/research` does a few quick lookups before it asks. If the owner
  opens another conversation in that moment, the card and answer both land there, as the answer does
  today. This change keeps them together and doesn't fix that.
- **Going back to an older app version:** it has no view for the new entry kind, so the card doesn't show.
