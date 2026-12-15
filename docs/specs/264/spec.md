---
issue: 264
type: Feature
risk: medium
files_touched:
  - src/renderer/ToolInput.tsx
  - src/renderer/pages/pipeline/Inspector.tsx
  - src/renderer/pages/settings/Owner.tsx
  - src/renderer/components.tsx
  - src/renderer/template.ts
  - src/renderer/styles.css
  - src/shared/form.ts
  - src/codehost/tools.ts
  - src/connectors/github.ts
  - src/connectors/slack.ts
  - src/connectors/discord.ts
  - src/connectors/email.ts
  - src/connectors/webhook.ts
  - src/connectors/folder.ts
  - src/connectors/freshdesk.ts
  - src/connectors/web-search.ts
  - test/forms.test.ts
  - test/tool-input.test.ts
  - skills/night-shift-pipeline/reference/catalog.md
  - docs/USER-GUIDE.md
  - docs/WRITING-MODULES.md
---

# Spec for #264: Always provide form input for tools

## Goal

Wherever you give a tool its input, you fill in a form made from that tool's parameters, never a
box of JSON. Each field has help with an example, and the form shows which fields are required and
which are optional. The first case is Settings → App → **Also message me**. The same form is used
for pipeline Action/Monitor **Input** and a schedule trigger's **Input**. JSON is left only for a
tool that doesn't describe its input.

## Scope

1. **One shared tool-input form.** Move `ToolInput` out of `pages/pipeline/Inspector.tsx` into a
   new `src/renderer/ToolInput.tsx`, together with `useTools`.
   - It can't go in `components.tsx`: it needs `SlackChannels` from `pages/settings/shared.tsx`,
     which imports `components.tsx`, so that would make an import cycle.
   - The Inspector (Action, Monitor and schedule-trigger **Input**) and Owner.tsx both use it.
2. **No "Edit as JSON" for tools that have a form.** Remove the per-input **Edit as JSON** link
   and the `raw` state from `ToolInput`. The whole step's **Edit as JSON** in the Inspector stays.
3. **Also message me uses the form.**
   - The **Input (JSON)** textarea and the JSON parse on Save go away. `draft.notify.input` is
     edited as a value.
   - The notify variables are offered in text fields the same way item fields are offered in
     pipeline steps.
4. **Required and optional are shown.** In every `SchemaForm` (tool inputs and module settings
   alike):
   - A required field with no default keeps its ` *`.
   - Other fields show a small **optional** tag next to the label (except switches, check groups
     and groups).
   - A tool-input form ends with a one-line key: "* required".
5. **Built-in tool fields are described.** Every input field of every built-in connector tool gets
   a `.describe()` text that says what it is, with an example where the value has a format (e.g.
   "The issue or PR, e.g. owner/repo#123."):
   - the code-host tools;
   - GitHub's own tools;
   - Slack, Discord, Email, Webhook, Folder and Freshdesk;
   - Web search.

   The texts also reach AI runs (`ToolDef.input` becomes the tool's JSON Schema there), so they are
   written to read well for both.
6. **A test enforces it.** Each connector's fixed tool list moves out of its `connect` closure into
   an exported function, so the test can reach it:
   - `slackTools()`, `discordTools()`, `emailTools()`, `webhookTools()`, `folderTools()`,
     `freshdeskTools()`;
   - `webSearchTools(domains)`: its descriptions take the domains text;
   - `githubTools()` and `codeHostTools(w)` exist already; export `githubTools`.

   `connect` returns the same list, so behaviour is unchanged. A new test checks every field of
   every one of those tools. Code hosts are reached through `toolList()` on their `BUILTINS`
   entries, because Azure DevOps's `WORDS` isn't exported.
8. **Every built-in tool has an `input`.** Four code-host tools take no input and have no `input`:
   `repos`, `account_repos`, `viewer` and `co_author`. Each gets `input: (z) => z.object({})`. The
   form then says "This tool takes no input." instead of showing the JSON box meant for tools that
   don't describe their input. The test requires `input` on every built-in tool.
7. **Docs.** Update the user guide and WRITING-MODULES (see design.md), and regenerate the skill
   catalog.

## Non-goals

- **Module settings and trigger queries.** Every built-in already gets a form, and
  `test/forms.test.ts` enforces that. Their JSON fallback for third-party modules that describe
  nothing stays.
- **The whole step's Edit as JSON** (`Inspector.tsx` ~511) and a custom step's **Settings** JSON
  (~742) stay. They are advanced editors for the step file, not tool input.
- **MCP tools.** Their schemas come from the MCP server; Night Shift can't add descriptions. They
  still get a form (they always have an `inputSchema`). Fields without a description show no help.
- **Adding `toolList`** to more connectors (which would make the catalog list their tools before a
  connection exists). The test calls the exported functions directly.
- **Validating values** beyond required fields. Zod still validates the input when the tool runs.
- **Prefilling** notify input. The help text shows an example instead.
- Engine or host changes: `owner.set`, `tellOwner` and `toolInfo` are unchanged.

## Behaviour

### Pure helpers (`src/shared/form.ts`)

The decisions below are made by small pure functions, so they can be tested without a DOM:

| Helper | Used by | Decides |
| --- | --- | --- |
| `toolInputView` | `ToolInput` | which state the form shows |
| `isOptional` | `SchemaField` | whether a field gets the **optional** tag |
| `choicesWithSaved` | `SchemaField` (select) | adds a "(saved)" option for a saved value outside the choices |
| `keepKeys` | Owner.tsx | what input is kept on a tool change |
| `missingRequired` | Owner.tsx | whether Save is allowed |

### `ToolInput` (`src/renderer/ToolInput.tsx`)

Props as today: `connector`, `type`, `tool`, `value`, `onChange`, `fields?`. It adds an optional
`help?: ReactNode`, shown under the form. With no tool chosen, it draws nothing (the tool dropdown
says "Choose…").

| Tool list state | What shows |
| --- | --- |
| `connector.tools` loading | "Loading the tool's fields…" (dim). Value untouched. |
| `connector.tools` failed | The error, in red. Value untouched, nothing saved over it. |
| Tool not in the list (removed, or the connection is off) | "This connection doesn't list {tool} now; its saved input is kept." Value untouched. |
| Tool's `input` has fields | `SchemaForm` inside `SlackChannels` (channel suggestions) and `FieldOffers` (when `fields` is given), then "* required" and `help`. |
| Tool's `input` has no properties and `additionalProperties` isn't `true` or a schema | "This tool takes no input." |
| Tool's `input` has no properties but takes any keys (`additionalProperties` is `true` or a schema, e.g. an open MCP schema) | Same as the next row: the JSON box. |
| Tool's `input` is `null` (it doesn't describe its input) | "This tool doesn't describe its input. Enter it as JSON if its instructions say how." Then today's **Insert field…** picker (when `fields` is given) and the `JsonField` labelled "Input". |

Values the form doesn't draw aren't lost:
- `SchemaForm`'s `setKey` already keeps keys that aren't in the schema.
- A `select` (enum) field whose saved value isn't one of its choices (e.g. a `{field}`) lists it as
  an extra option "`<value>` (saved)", selected. It isn't shown as "Not set". This changes
  `SchemaField`'s `select` case.

### Required and optional (`SchemaField` in `components.tsx`)

- **Required:** `required && default === undefined`. The label keeps its ` *`, as today.
- **Optional:** neither required nor a switch, check group or group. `Field` gets an
  `optional?: boolean` prop. It renders `<span className="field-opt dim">optional</span>` after
  the label text inside `.field-label`.
- **Lists, rows, pairs and the advanced JSON field** have no `Field`; they draw a `<legend>` or
  `<summary>`. They show the same tag inside it, after the label text. `ListField`, `RowsField`
  and `PairsField` get an `optional` prop for this.
- The tag is part of the visible label only. The `label` string passed as `ariaLabel` and to
  `ModelPick`/`ChoicePick` is unchanged.
- A field with a default still shows "Default: …" as its placeholder, and also gets the tag.

### Also message me (`Owner.tsx`)

- The draft keeps `notify.input` as an object. Opening the page loads the saved input into the form.
- **Connector** change: tool becomes "" and input becomes `{}`.
- **Tool** change: input keeps only the keys the new tool's schema has. If the new tool has no
  schema, it is `{}`.
- The form is `ToolInput`, given:
  - the connector's `type`, so Slack channel suggestions work;
  - `fields` = the five notify variables as `FieldOffer`s in a new group `"ask"`, which
    `groupLabel` shows as **The question**:
    - `question`: the question;
    - `title`: the item's title;
    - `id`: the item's number;
    - `pipeline`: the pipeline's name;
    - `url`: the item's link.

    `known` is those five names, so typing `{` offers them and an unknown `{name}` is flagged.
  - `help`: "Text fields may use {question}, {title}, {id}, {pipeline} and {url}: type { to pick
    one. Example: {title}: {question} {url}".
- **Save:**
  - It is disabled while a connector or tool is missing (as today), or while a required field is
    empty. For a missing field, the button's title is "Fill in Text" (the field's label).
  - The check uses a new pure helper `missingRequired(schema, value): string[]` in
    `src/shared/form.ts`. It lists the top-level required fields with no default whose value is
    `undefined`, `null` or `""`.
  - The "isn't valid JSON" error goes away, except for a schema-less tool. There `JsonField`
    already reports bad JSON, and Save sends the last valid value.
- A failed message still only logs on the item, as today.

### Field descriptions

- Every built-in tool input field has a description. Where the value has a format, it ends with an
  example:
  - code-host `ref`: "The issue or PR, e.g. owner/repo#123 (Azure DevOps: project/repo#123)";
  - `repo`: "The repo, as owner/name. Leave empty for the connection's default repo.";
  - Slack `threadTs`: "The thread's first message ts, e.g. 1712345678.000100";
  - Slack `channel` (`ch`): "A channel name, e.g. #builds, or its ID, e.g. C0123ABCD";
  - Webhook `data`: "Extra names and values sent with the message, e.g. severity = high".
- Shared helpers keep repeated fields worded the same:
  - `codehost/tools.ts`: `ref`, `repo`, `body`, `branch`;
  - Slack: `ch`, `ts`;
  - Freshdesk: `id`.
- Slack `send`'s `channel` keeps its title, suggestion and text.

## Edge cases

- **Saved input from before this change** (any JSON) loads into the form.
  - Keys the tool doesn't have are kept until the tool changes. Zod strips them when the tool runs,
    as today.
  - A select value that isn't a choice shows as "(saved)".
- **Saved tool removed** from the connection: the form shows the "doesn't list" note. Save keeps
  the saved input. The Tool dropdown in Owner lists the saved tool so it isn't silently cleared,
  the same way the Inspector's `ToolSelect` does.
- **The connection is turned off or deleted:** `connector.tools` errors or the connector is
  missing. The error shows, and the input stays.
- **A number or switch field in notify input** shows **Use a field**, because Owner passes
  `FieldOffers`. That is accepted: `tellOwner`'s `fillValue` keeps a whole `{id}` as a number, so
  it works.
- **Raw edits without a whole-step JSON editor.** A schedule trigger has no **Edit as JSON** of its
  own. Its input can still be edited raw in the pipeline's **File** tab (the YAML), and the guide
  says so.
- **`link_issues.to`** (`z.preprocess` to an array) must draw as a list, not JSON. The new test
  catches it. If its `io: "input"` JSON Schema isn't `array` of `string`, fix the schema so it is,
  and keep the preprocess, so one value on its own is still a list of one.
- **Webhook `data`** (`z.record(z.string(), z.unknown())`) draws as name/value **pairs**, not JSON.
- **Schedule triggers** pass no `fields`, so they get plain text boxes, as today.
- **Third-party connectors** whose tools have no `input` get the JSON box with the note. Those with
  undescribed fields get the form without help text.

## Tests

1. **`test/forms.test.ts`, new `describe("tool inputs")`:** for each built-in tool list (Scope 6,
   plus `toolList()` of every `BUILTINS` connector that has one), and for each tool:
   - it has an `input`;
   - converted as `toolInfo` does (`io: "input"`), `problems()` is `[]`: every field is described,
     and none is drawn as JSON.

   The test name names the connector and the tool.
The repo has no React component tests (vitest runs in node, with no DOM library). So the form's
decisions live in pure helpers in `src/shared/form.ts`, which `ToolInput`, `SchemaField` and
Owner.tsx call. The tests cover those helpers, and the UI is checked by hand.

2. **`test/tool-input.test.ts` (new), on the pure helpers:**
   - `missingRequired(schema, value)`:
     - a required `text` that is empty → `["text"]`;
     - `""` and `null` count as missing;
     - fields with a default and optional fields never count;
     - no schema → `[]`.
   - `isOptional(name, schema, required)`:
     - a required field with no default → false;
     - a required field with a default → true;
     - not required → true;
     - a boolean, a check group or a group → false.
   - `keepKeys(schema, value)` (used on a tool change): keeps only the schema's top-level keys.
     A `null` schema or a non-object value gives `{}`.
   - `toolInputView(state)`, which takes `{ loading, error, tools, tool }` and returns one of
     `"none" | "loading" | "error" | "missing" | "form" | "empty" | "json"`:
     - no tool → `none`;
     - loading → `loading`;
     - error → `error`;
     - a tool that isn't listed → `missing`;
     - a schema with properties → `form`;
     - `{type:"object",properties:{}}` → `empty`;
     - `{type:"object",additionalProperties:true}` → `json`;
     - `input: null` → `json`.
   - `choicesWithSaved(choices, value)`: a value outside the choices is added as "`<value>` (saved)";
     a value among them, or `undefined`, leaves the list unchanged.
3. **By hand (`npm run dev`):**
   - Settings → App → **Also message me** with a Slack connector and `send`:
     - **Channel** offers channels;
     - **Text** offers `{question}` and the other variables on `{`;
     - optional fields are tagged;
     - Save is disabled with "Fill in Text" until **Text** is set;
     - after Save and a reload, the values come back.
   - A connector whose saved notify tool was `post_message` with JSON saved before this change: it
     loads into the form.
   - A pipeline Action step with GitHub `comment`: fields have help, and there is no per-input
     **Edit as JSON**. The whole-step **Edit as JSON** still works.
4. **Existing:**
   - `test/user-guide.test.ts`;
   - `test/doc-links.test.ts`;
   - the catalog test in `test/forms.test.ts` (after `npm run skill:catalog`);
   - `test/slack-channels.test.ts`;
   - any test that finds **Edit as JSON** on an Action input: update it to the whole-step one, or
     remove it.

## Risks

- **Removing the per-input Edit as JSON** takes away a shortcut pipeline authors may use, e.g. for
  a value the form can't hold. The whole-step **Edit as JSON** (steps) and the **File** tab
  (triggers) still edit it, and the "(saved)" option keeps such values visible.
- **The optional tag shows on every settings form too.** This is intended (one rule), but it adds
  text to many forms. Because a `<label>` wraps its input, the tag becomes part of the field's
  accessible name. `aria-label`s that are set explicitly aren't affected.
- **Rewording tool schemas changes what AI runs see** (descriptions are part of each tool's JSON
  Schema). The change is additive text only, with no change to types, names or limits. The
  catalog changes and must be regenerated.
- **Hoisting tool lists out of `connect` closures** has to keep them free of per-connection state.
  Only Web search's descriptions use settings (the domains text), so it takes them as a parameter.
- **Size:** about 120 field descriptions across 9 files. They are mechanical, but each needs care
  to be accurate.
