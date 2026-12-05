import { defineConnector } from "../sdk/index.js";
import { cleanAddress, sendMail, type Security } from "./smtp.js";
import { isPrivateHost } from "./web-search.js";

/**
 * Email connector: sends notices through an SMTP server to a fixed list of recipients.
 *
 * - Gmail: host smtp.gmail.com, port 465, security tls, username your Gmail address, and an
 *   app password (Google Account → Security → 2-Step Verification → App passwords) as the
 *   `password` secret. Signing in with Google (OAuth) isn't built.
 * - Outlook / Microsoft 365: smtp.office365.com, 587, starttls (where the tenant allows SMTP AUTH).
 * - Any other server or relay works the same way.
 *
 * Recipients come from the connector's settings only, never from a tool call, so an AI run with
 * write access can't mail anyone else.
 */

interface Cfg {
  host: string;
  port: number;
  security: Security;
  username?: string;
  from: string;
  to: string[];
  subjectPrefix: string;
  allowPrivate: boolean;
}

export default defineConnector({
  kind: "connector",
  type: "email",
  title: "Email (SMTP)",
  description: "Send notices by email through an SMTP server (Gmail with an app password, Outlook, any mail server).",
  secrets: ["password"],
  secretHelp: {
    password: "The mail account's password. For Gmail, an app password (Google Account → Security → 2-Step Verification → App passwords), not your normal password.",
  },
  configSchema: (z) =>
    z.object({
      host: z.string().min(1),
      port: z.number().int().min(1).max(65535).default(465),
      security: z.enum(["tls", "starttls", "none"]).default("tls"),
      username: z.string().optional(),
      from: z.string().min(3),
      to: z.array(z.string().min(3)).min(1),
      subjectPrefix: z.string().max(60).default("Night Shift: "),
      /** A server on this machine or the local network (a relay). Plain "none" needs it. */
      allowPrivate: z.boolean().default(false),
    }),
  create(ctx) {
    const cfg = ctx.config as Cfg;
    const check = () => {
      if (!cfg.allowPrivate && isPrivateHost(cfg.host)) throw new Error(`${cfg.host} is on this machine or a private network; turn on allowPrivate to use it`);
      if (cfg.security === "none" && !cfg.allowPrivate) throw new Error("Unencrypted mail (security none) is only for a local relay; turn on allowPrivate");
      cleanAddress(cfg.from);
      cfg.to.forEach(cleanAddress);
    };
    return {
      tools: () => [
        {
          name: "send",
          access: "write",
          description: "Email a notice to the connector's recipients.",
          input: (z) => z.object({ text: z.string().min(1).max(100_000), title: z.string().max(300).optional() }),
        },
      ],
      async call(tool, input) {
        if (tool !== "send") throw new Error(`${ctx.name} has no tool "${tool}"`);
        const i = input as { text: string; title?: string };
        check();
        const password = cfg.username ? await ctx.secret("password") : undefined;
        if (cfg.username && !password) throw new Error(`${ctx.name} needs its password secret`);
        const subject = `${cfg.subjectPrefix}${i.title ?? i.text.split("\n")[0]!}`.slice(0, 200);
        const r = await sendMail({ host: cfg.host, port: cfg.port, security: cfg.security, username: cfg.username, password, from: cfg.from, to: cfg.to, subject, text: i.text });
        return { sent: true, to: r.accepted };
      },
      async status() {
        try {
          check();
        } catch (e) {
          return { ok: false, detail: (e as Error).message };
        }
        if (cfg.username && !(await ctx.secret("password"))) return { ok: false, detail: "password secret isn't set" };
        return { ok: true, detail: `${cfg.host}:${cfg.port} → ${cfg.to.length} recipient${cfg.to.length > 1 ? "s" : ""}` };
      },
    };
  },
});
