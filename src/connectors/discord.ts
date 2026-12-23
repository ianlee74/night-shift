import { defineConnector, type ToolDef } from "../sdk/index.js";
import { retryAfter } from "./http.js";
import { callSignal } from "../core/call-signal.js";
import { webhookBody } from "./webhook.js";

/**
 * Discord connector: posts notices to a Discord channel through a channel webhook
 * (Channel settings → Integrations → Webhooks → New webhook → Copy webhook URL).
 *
 * It has one tool, `send`, so it works as a notification channel. Mentions are switched off,
 * so a notice can't ping @everyone. The webhook URL is the secret `url`: anyone with it can post.
 */

const HOSTS = ["discord.com", "discordapp.com", "canary.discord.com", "ptb.discord.com"];

/** Discord's tools: every input is described, so the app can draw a form for it. */
export function discordTools(): ToolDef[] {
  return [
    {
      name: "send",
      access: "write",
      description: "Post a notice to the Discord channel.",
      input: (z) =>
        z.object({
          text: z.string().min(1).max(20_000).describe("The message, e.g. \"Build failed on main\". Discord shows the first 2,000 characters."),
          title: z.string().max(300).optional().describe("A heading shown in bold above the text, e.g. \"Needs you\"."),
        }),
    },
  ];
}

export default defineConnector({
  kind: "connector",
  type: "discord",
  title: "Discord",
  description: "Post notices to a Discord channel through its webhook.",
  secrets: ["url"],
  secretHelp: {
    url: "The channel's webhook URL: Channel settings → Integrations → Webhooks → New Webhook → Copy Webhook URL.",
  },
  configSchema: (z) =>
    z.object({
      /** Overrides the webhook's own name for these posts. */
      username: z
        .string()
        .max(80, "Keep the name under 80 characters")
        .optional()
        .describe("Optional. The name shown on Night Shift's posts in the channel. Left empty, the webhook's own name is used.")
        .meta({ title: "Post as" }),
    }),
  create(ctx) {
    const cfg = ctx.config as { username?: string };
    const target = async () => {
      const url = await ctx.secret("url");
      if (!url) throw new Error(`${ctx.name} needs its url secret (the channel's webhook URL)`);
      let u: URL;
      try {
        u = new URL(url);
      } catch {
        throw new Error(`${ctx.name}'s url secret isn't a URL`);
      }
      // Never echo the URL: it is the secret.
      if (u.protocol !== "https:" || !HOSTS.includes(u.hostname) || !u.pathname.startsWith("/api/webhooks/")) throw new Error(`${ctx.name}'s url secret isn't a Discord webhook URL`);
      return u;
    };
    return {
      tools: discordTools,
      async call(tool, input) {
        if (tool !== "send") throw new Error(`${ctx.name} has no tool "${tool}"`);
        const i = input as { text: string; title?: string };
        const u = await target();
        const body = { ...webhookBody("discord", i.text, i.title), ...(cfg.username ? { username: cfg.username } : {}) };
        for (let attempt = 0; ; attempt++) {
          const r = await fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: callSignal(30_000) });
          if (r.status === 429 && attempt < 2) {
            const wait = Math.min(retryAfter(r.headers.get("retry-after"), 2), 30);
            await new Promise((res) => setTimeout(res, wait * 1000));
            continue;
          }
          if (!r.ok) throw Object.assign(new Error(`Discord answered ${r.status}`), { status: r.status });
          return { sent: true };
        }
      },
      /** Asks Discord about the webhook (a GET posts nothing), so a deleted or mistyped webhook shows up here. */
      async status() {
        try {
          const u = await target();
          const r = await fetch(u, { signal: callSignal(15_000) });
          if (r.status === 401 || r.status === 404) return { ok: false, detail: "Discord doesn't know this webhook: it was deleted or the URL is wrong. Copy the URL again from the channel's Integrations → Webhooks." };
          if (!r.ok) return { ok: false, detail: `Discord answered ${r.status}` };
          const w = (await r.json().catch(() => ({}))) as { name?: string; channel_id?: string };
          return { ok: true, detail: `Discord knows the webhook${w.name ? ` "${w.name}"` : ""}. Nothing was posted; use Send a test message to post one.` };
        } catch (e) {
          return { ok: false, detail: (e as Error).name === "TimeoutError" ? "Discord didn't answer" : (e as Error).message };
        }
      },
    };
  },
});
