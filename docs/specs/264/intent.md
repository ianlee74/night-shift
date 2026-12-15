# Intent for #264: Always provide form input for tools

Taken from the intent comment on the issue. Nobody answered its open questions, so the answers
below are the defaults this spec chose. They are **assumed, not agreed**: a review can change them.

## Summary

Replace raw JSON text boxes for tool input with a form built from the chosen tool's parameters.
Each field gets help text with an example and shows whether it's required. The issue's example is
Settings → App → **Also message me** with Slack's `send` tool. Make this the documented standard
everywhere the app asks for tool input, and update every place that still asks for raw JSON.

## Type

Feature. The JSON box works as designed, but people who aren't developers find it hard to use. The
issue asks for a better way to enter input and one UI rule for the whole app.

## Problem

- **Also message me** (`src/renderer/pages/settings/Owner.tsx`) shows an **Input (JSON)** textarea,
  so you have to know the tool's input shape (Slack `send`: channel, text, title).
- Pipeline tool steps already have the right thing: `ToolInput` in `pipeline/Inspector.tsx` draws
  `SchemaForm` from the tool's `input` schema (from `connector.tools`). It also has an
  **Edit as JSON** link, and falls back to JSON when the tool has no schema. Owner.tsx doesn't use it.
- Many built-in tool schemas have no `.describe()` text or examples: Slack, Email, Discord and
  Webhook `send`, Slack `post_message`, and most code-host (GitHub, Azure DevOps) tools. So even a
  form shows little help.

## Acceptance

- Choose a connector and tool under **Also message me** and you get one field per parameter:
  required fields are marked, optional ones are labelled, and each has help text with an example.
  `{question}`, `{title}`, `{id}`, `{pipeline}` and `{url}` still work.
- Saved notify input loads into the form. A JSON box appears only for a tool that doesn't describe
  its input.
- Built-in tools describe their fields. The comment says "send-style tools"; widening this to
  every built-in tool follows from assumed answer 3.
- The user guide states the rule: tool input is always a form.

## Open questions and the defaults chosen (assumed)

1. **Does "all instances" include module settings and trigger queries that fall back to JSON when a
   schema is missing, or only tool inputs?**
   *Assumed:* every place you enter a **tool's input**:
   - **Also message me**;
   - an Action or Monitor step's **Input**;
   - a schedule trigger's **Input**.

   Module settings and trigger queries already draw a form for every built-in module, and
   `test/forms.test.ts` enforces that. Some JSON stays, as advanced fallbacks:
   - the JSON fallback for third-party modules that describe nothing;
   - the whole-step **Edit as JSON** in the pipeline editor;
   - a custom step's **Settings**.

   The guide says so.
2. **Keep an Edit as JSON escape hatch?**
   *Assumed:* not for tool input when the tool has a form. The per-input **Edit as JSON** link
   goes. In the pipeline editor, the whole step's **Edit as JSON** stays the power-user route. JSON
   input remains only for tools that don't describe their input.
3. **Should a test require every built-in tool field to have a description?**
   *Assumed:* yes. A test checks that every input field of every built-in connector tool has a
   description and is drawn as a real field, never as JSON. This is the same rule
   `test/forms.test.ts` already applies to module settings.
