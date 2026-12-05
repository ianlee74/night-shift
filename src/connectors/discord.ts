import { defineConnector } from "../sdk/index.js";
import { retryAfter } from "./http.js";
import { webhookBody } from "./webhook.js";

/**
 * Discord connector: posts notices to a Discord channel through a channel webhook
 * (Channel settings → Integrations → Webhooks → New webhook → Copy webhook URL).
 *
 * It has one tool, `send`, so it works as a notification channel. Mentions are switched off,
 * so a notice can't ping @everyone. The webhook URL is the secret `url`: anyone with it can post.
 */

const HOSTS = ["discord.com", "discordapp.com", "canary.discord.com", "ptb.discord.com"];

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
      tools: () => [
        {
          name: "send",
          access: "write",
          description: "Post a notice to the Discord channel.",
          input: (z) => z.object({ text: z.string().min(1).max(20_000), title: z.string().max(300).optional() }),
        },
      ],
      async call(tool, input) {
        if (tool !== "send") throw new Error(`${ctx.name} has no tool "${tool}"`);
        const i = input as { text: string; title?: string };
        const u = await target();
        const body = { ...webhookBody("discord", i.text, i.title), ...(cfg.username ? { username: cfg.username } : {}) };
        for (let attempt = 0; ; attempt++) {
          const r = await fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
          if (r.status === 429 && attempt < 2) {
            const wait = Math.min(retryAfter(r.headers.get("retry-after"), 2), 30);
            await new Promise((res) => setTimeout(res, wait * 1000));
            continue;
          }
          if (!r.ok) throw new Error(`Discord answered ${r.status}`);
          return { sent: true };
        }
      },
      async status() {
        try {
          await target();
          return { ok: true, detail: "Discord webhook" };
        } catch (e) {
          return { ok: false, detail: (e as Error).message };
        }
      },
    };
  },
});
