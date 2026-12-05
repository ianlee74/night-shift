// An example notification channel for Night Shift 2: posts notices to an ntfy topic
// (https://ntfy.sh or your own ntfy server), which pushes them to your phone.
//
// Any connector with a write tool `send` taking { text, title? } is a notification channel: it
// appears in Settings → Notifications with a "Send test" button, and notice rules can use it.
// Copy this folder into <Night Shift home>/modules/ and trust it with `ns module trust notify-channel`.

/** Connector: one ntfy topic. The topic is a secret, because anyone who knows it can read it. */
const ntfy = {
  kind: "connector",
  type: "demo-ntfy",
  title: "ntfy push (example)",
  description: "Push notices to your phone through an ntfy topic.",
  secrets: ["topic"],
  configSchema: (z) =>
    z.object({
      server: z.string().url().default("https://ntfy.sh"),
      priority: z.number().int().min(1).max(5).default(3),
    }),
  create: (ctx) => {
    const target = async () => {
      const topic = await ctx.secret("topic");
      if (!topic || !/^[A-Za-z0-9_-]{1,64}$/.test(topic)) throw new Error(`${ctx.name} needs its topic secret (letters, digits, - and _)`);
      const u = new URL(ctx.config.server);
      if (u.protocol !== "https:") throw new Error(`${ctx.name}'s server must use https`);
      return new URL(`/${topic}`, u);
    };
    return {
      tools: () => [
        {
          name: "send",
          access: "write",
          description: "Push a notice to the ntfy topic.",
          // The destination comes from settings and secrets, never from the tool's input.
          input: (z) => z.object({ text: z.string().min(1).max(4000), title: z.string().max(200).optional() }),
        },
      ],
      async call(tool, input) {
        if (tool !== "send") throw new Error(`${ctx.name} has no tool "${tool}"`);
        const headers = { "content-type": "text/plain; charset=utf-8", priority: String(ctx.config.priority) };
        // Header values must be one line of plain text.
        if (input.title) headers.title = input.title.replace(/[^\x20-\x7e]/g, " ").slice(0, 200);
        const r = await fetch(await target(), { method: "POST", headers, body: input.text, signal: AbortSignal.timeout(30_000) });
        // Never put the URL in an error: the topic is the secret.
        if (!r.ok) throw new Error(`ntfy answered ${r.status}`);
        return { sent: true };
      },
      async status() {
        try {
          await target();
          return { ok: true, detail: ctx.config.server };
        } catch (e) {
          return { ok: false, detail: e.message };
        }
      },
    };
  },
};

export default [ntfy];
