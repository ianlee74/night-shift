# Design for #264: Always provide form input for tools

## Settings → App → You → Also message me

Before: **Connector**, **Tool**, then an **Input (JSON)** textarea.

After, with the toggle **Send a message when a question is waiting** on:

```
Connector [Team Slack (slack) v]   Tool [send v]

Channel  optional
[#builds                         ]   ← offers the bot's channels
The channel to post to. Night Shift has to be in it: …
Text *
[{title}: {question} {url}       ]   ← typing { offers the question's fields
The message, e.g. "Build failed on main". Up to 40,000 characters.
Title  optional
[                                ]
A heading shown above the text, e.g. "Needs you".
* required
Text fields may use {question}, {title}, {id}, {pipeline} and {url}: type { to pick one.
Example: {title}: {question} {url}
                                                   [Save]
```

The field texts above are examples. The real texts come from each tool's schema descriptions.

### States of the input area

| State | Shown |
| --- | --- |
| No tool chosen | Nothing below the dropdowns. **Save** is disabled, titled "Choose the tool that sends the message" (unchanged). |
| Loading the tool list | "Loading the tool's fields…" |
| Tool list failed | The error in red. The saved input is kept. |
| Saved tool no longer listed | "This connection doesn't list {tool} now; its saved input is kept." The Tool dropdown shows the saved name. |
| Tool takes no input | "This tool takes no input." |
| Tool doesn't describe its input | "This tool doesn't describe its input. Enter it as JSON if its instructions say how." and a JSON box labelled **Input** |
| A required field is empty | **Save** is disabled, titled "Fill in Text" (the field's label) |

- In the field list a `{` opens, the variables are grouped under **The question**:
  - `{question}`: the question;
  - `{title}`: the item's title;
  - `{id}`: the item's number;
  - `{pipeline}`: the pipeline's name;
  - `{url}`: the item's link.
- An unknown `{name}` gets the usual warning under the box.

## Pipeline editor: Action, Monitor and schedule-trigger Input

- The same form, with the same states. **Edit as JSON** under the input is gone.
- To edit the raw input, use the step's own **Edit as JSON** at the bottom of the Inspector. For a
  schedule trigger, use the pipeline's **File** tab.
- **Insert field…** stays only beside the JSON box for a tool that doesn't describe its input.
- A choice field whose saved value isn't one of its choices (e.g. `{priority}`) lists it as
  "{priority} (saved)".

## Every settings form (connectors, providers, functions, triggers)

- Fields that aren't required show a small dim **optional** after the label. Switches, check groups
  and groups don't get it.
- Required fields keep their ` *`.

## docs/USER-GUIDE.md

1. **App → You → Also message me** (~L2614). Replace "with an **Input (JSON)** that may use …" with:

   > …through a connector's tool (a Slack DM, an email). Pick the **Connector** and **Tool**, then
   > fill in the tool's fields. Required ones are marked `*` and the rest say **optional**, and each
   > has help with an example. Text fields may use `{question}`, `{title}`, `{id}`, `{pipeline}` and
   > `{url}`: type `{` to pick one. **Save** stays off until every required field is filled in. A
   > failed message never affects the work.

2. **Picking fields** (~L849–851). Replace "With **Edit as JSON**, **Insert field…** copies
   `"{name}"` to paste as a string value." with:

   > A tool that doesn't describe its input gets a JSON box instead, with **Insert field…** to copy
   > `"{name}"` and paste it as a string value. To edit any input as JSON, use the step's
   > **Edit as JSON** (for a schedule trigger, the pipeline's **File** tab).

3. **A new short rule**, in the chapter that describes forms and settings, next to where module
   settings forms are explained. Call it "Forms, not JSON":

   > Wherever you give a tool its input (Action and Monitor steps, schedule triggers, Also message
   > me), and wherever you set a module's settings, Night Shift shows a form made from what the tool
   > or module describes. Each field has its help, required ones are marked `*`, and the rest say
   > **optional**. A JSON box appears only when a third-party tool or module doesn't describe its
   > input. The step's **Edit as JSON** and a custom step's **Settings** are there for advanced
   > edits.

   Link it from the Action step's **Input** description.

4. Remove every other mention of a per-input **Edit as JSON**. The whole-step one (~L648, ~L1302)
   stays.

## docs/WRITING-MODULES.md

At the tool definition (`ToolDef.input`), add: "Describe every input field with `.describe()`, with
an example when the value has a format (e.g. `"The issue, e.g. owner/repo#123."`). The app draws
the tool's form from it, and AI runs read it as the tool's schema. A tool without `input` gets a
JSON box."
