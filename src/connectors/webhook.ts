import { defineConnector, type ToolDef } from "../sdk/index.js";
import { retryAfter } from "./http.js";
import { callSignal } from "../core/call-signal.js";
import { isPrivateHost } from "./web-search.js";

/**
 * Webhook connector: posts a message to an incoming-webhook URL. Covers Discord, Slack incoming
 * webhooks, Microsoft Teams (workflow webhooks) and any service that takes a JSON POST. Mostly
 * used by pipelines' notify rules ("tell #builds when work is done").
 *
 * The URL is a secret (`url`): a webhook URL is all anyone needs to post. Local and private
 * network addresses are refused unless `allowPrivate` is on (for a self-hosted service).
 */

type Format = "discord" | "slack" | "teams" | "json";

export function webhookBody(format: Format, text: string, title?: string, extra?: Record<string, unknown>) {
  const full = title ? `**${title}**\n${text}` : text;
  switch (format) {
    case "discord":
      return { content: full.slice(0, 2000), allowed_mentions: { parse: [] } };
    case "slack":
      return { text: (title ? `*${title}*\n${text}` : text).slice(0, 40_000) };
    case "teams":
      return {
        type: "message",
        attachments: [
          {
            contentType: "application/vnd.microsoft.card.adaptive",
            content: {
              type: "AdaptiveCard",
              version: "1.4",
              body: [...(title ? [{ type: "TextBlock", text: title, weight: "Bolder", wrap: true }] : []), { type: "TextBlock", text, wrap: true }],
            },
          },
        ],
      };
    default:
      return { text, ...(title ? { title } : {}), ...(extra ?? {}) };
  }
}

/** The webhook's tools: every input is described, so the app can draw a form for it. */
export function webhookTools(): ToolDef[] {
  return [
    {
      name: "send",
      access: "write",
      description: "Post a message to the webhook.",
      input: (z) =>
        z.object({
          text: z.string().min(1).max(20_000).describe("The message, e.g. \"Build failed on main\"."),
          title: z.string().max(300).optional().describe("A heading shown above the text, e.g. \"Needs you\"."),
          data: z.record(z.string(), z.unknown()).optional().describe("Extra names and values sent with the message, e.g. severity = high. Used by the Other service only."),
        }),
    },
  ];
}

export default defineConnector({
  kind: "connector",
  type: "webhook",
  title: "Webhook",
  description: "Post messages to a Discord, Slack, Teams or other incoming webhook.",
  secrets: ["url"],
  secretHelp: {
    url: "The incoming-webhook URL to post to (Teams, Slack, or any service). Anyone with it can post, so it is kept secret.",
  },
  configSchema: (z) =>
    z.object({
      format: z
        .enum(["discord", "slack", "teams", "json"])
        .default("json")
        .describe("The kind of service the webhook belongs to, so messages are laid out the way it expects. Choose Other for any service not listed.")
        .meta({
          title: "Service",
          options: { discord: "Discord", slack: "Slack", teams: "Microsoft Teams", json: "Other (plain text and title)" },
        }),
      allowPrivate: z
        .boolean()
        .default(false)
        .describe("Turn on to post to a service on this computer or your local network (also allows plain http addresses). Leave it off for internet services.")
        .meta({ title: "Allow a local address" }),
    }),
  create(ctx) {
    const cfg = ctx.config as { format: Format; allowPrivate: boolean };
    return {
      tools: webhookTools,
      async call(tool, input) {
        if (tool !== "send") throw new Error(`${ctx.name} has no tool "${tool}"`);
        const i = input as { text: string; title?: string; data?: Record<string, unknown> };
        const url = await ctx.secret("url");
        if (!url) throw new Error(`${ctx.name} needs its url secret`);
        const u = new URL(url);
        if (u.protocol !== "https:" && !(cfg.allowPrivate && u.protocol === "http:")) throw new Error("Webhook URLs must use https");
        if (!cfg.allowPrivate && isPrivateHost(u.hostname)) throw new Error("The webhook URL is on this machine or a private network; turn on allowPrivate to use it");
        for (let attempt = 0; ; attempt++) {
          const r = await fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(webhookBody(cfg.format, i.text, i.title, i.data)), signal: callSignal(30_000) });
          if (r.status === 429 && attempt < 2) {
            const wait = Math.min(retryAfter(r.headers.get("retry-after"), 2), 30);
            await new Promise((res) => setTimeout(res, wait * 1000));
            continue;
          }
          // Never echo the URL: it is the secret.
          if (!r.ok) throw Object.assign(new Error(`The webhook answered ${r.status}`), { status: r.status });
          return { sent: true };
        }
      },
      async status() {
        // A webhook can't be checked without posting, so this only says the URL is set.
        return (await ctx.secret("url")) ? { ok: true, detail: `The ${cfg.format} webhook URL is set. Nothing was posted; use Send a test message to post one.` } : { ok: false, detail: "url secret isn't set" };
      },
    };
  },
});
