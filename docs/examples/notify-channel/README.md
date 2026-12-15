# Notify channel (example folder module)

A notification channel in one file: a connector that pushes Night Shift's notices to an
[ntfy](https://ntfy.sh) topic, so they reach your phone.

A pipeline decides *what* a notice says and *when* it's sent: a notice is an action step that
calls a `send` tool. A connector decides *how* it's delivered. Any connector with a write tool
named `send` that takes `{ text, title? }` works as a channel. The built-in ones are Discord,
Email (SMTP), Slack and Webhook; this example shows how to add your own. The tutorial
[Write your first connector](../../tutorials/first-connector.md) walks through it.

## Use it

1. Copy this folder to `<Night Shift home>\modules\notify-channel`.
2. Trust it: `ns module trust notify-channel` (or Settings → Modules).
3. Settings → Connectors → Add → **ntfy push (example)**. Set the `topic` secret to a hard-to-guess
   name, and subscribe to the same topic in the ntfy app.
4. In a pipeline, add an action step: connection the ntfy one, tool `send`, input
   `{text: "Done: {{title}}"}`, drawn from the output that should announce it.

## Points worth copying

- **The destination lives in settings and secrets**, never in the tool's input. AI runs granted
  write access to the connector can only send *a* notice, not choose where it goes.
- **Errors never include the secret**: the topic is part of the URL, so errors give only the status.
- `status()` checks the settings without sending anything, so the Connectors page can show
  whether the channel is ready.
