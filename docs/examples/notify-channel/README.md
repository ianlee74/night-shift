# Notify channel (example folder module)

A notification channel in one file: a connector that pushes Night Shift's notices to an
[ntfy](https://ntfy.sh) topic, so they reach your phone.

Night Shift decides *what* a notice says and *when* it's sent (Settings → Notifications, or a
pipeline's Deliver step). A connector decides *how* it's delivered. Any connector with a write
tool named `send` that takes `{ text, title? }` counts as a channel. The built-in ones are Discord,
Email (SMTP), Slack and Webhook; this example shows how to add your own.

## Use it

1. Copy this folder to `<Night Shift home>\modules\notify-channel`.
2. Trust it: `ns module trust notify-channel` (or Settings → Modules).
3. Settings → Connectors → Add → **ntfy push (example)**. Set the `topic` secret to a hard-to-guess
   name, and subscribe to the same topic in the ntfy app.
4. Settings → Notifications: **Send test** next to the new channel, then add a notice, e.g. "When
   work is Failed or Needs you, send through ntfy".

## Points worth copying

- **The destination lives in settings and secrets**, never in the tool's input. AI runs granted
  write access to the connector can only send *a* notice, not choose where it goes.
- **Errors never include the secret**: the topic is part of the URL, so errors give only the status.
- `status()` checks the settings without sending anything, so the Connectors page can show
  whether the channel is ready.
