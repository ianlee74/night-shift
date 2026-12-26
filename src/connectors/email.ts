import { defineConnector, type ToolDef } from "../sdk/index.js";
import { cleanAddress, sendMail, type Security } from "./smtp.js";
import { isPrivateHost } from "../core/outbound.js";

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

/** Email's tools: every input is described, so the app can draw a form for it. */
export function emailTools(): ToolDef[] {
  return [
    {
      name: "send",
      access: "write",
      description: "Email a notice to the connector's recipients.",
      input: (z) =>
        z.object({
          text: z.string().min(1).max(100_000).describe("The message body, e.g. \"Build failed on main\"."),
          title: z.string().max(300).optional().describe("The subject line, e.g. \"Needs you\". Left empty, the first line of the text is used."),
        }),
    },
  ];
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
      host: z
        .string()
        .min(1, "Type the mail server's address, e.g. smtp.gmail.com")
        .describe("The outgoing mail server's address, e.g. smtp.gmail.com for Gmail or smtp.office365.com for Outlook.")
        .meta({ title: "Mail server" }),
      port: z
        .number()
        .int("Type a whole number")
        .min(1, "Ports run from 1 to 65535")
        .max(65535, "Ports run from 1 to 65535")
        .default(465)
        .describe("The mail server's port. Usually 465 for a secure connection, or 587 for a connection that turns secure.")
        .meta({ title: "Port" }),
      security: z
        .enum(["tls", "starttls", "none"])
        .default("tls")
        .describe("How the connection to the mail server is protected. Use what your mail provider says; Gmail uses a secure connection on port 465, Outlook upgrades on port 587.")
        .meta({
          title: "Connection security",
          options: { tls: "Secure from the start (usually port 465)", starttls: "Upgrade to secure (usually port 587)", none: "Not encrypted (local relay only)" },
        }),
      username: z
        .string()
        .optional()
        .describe("Optional. The account name to sign in to the mail server with, usually your email address. Leave it empty if the server needs no sign-in; when set, the password secret is used.")
        .meta({ title: "Sign-in name" }),
      from: z
        .string()
        .min(3, "Type the sender's email address")
        .describe("The sender's email address shown on the notices, e.g. night-shift@example.com.")
        .meta({ title: "From address" }),
      to: z
        .array(z.string().min(3, "Type an email address").describe("A recipient's email address."))
        .min(1, "Add at least one recipient")
        .describe("Who receives the notices. Only these addresses are ever mailed.")
        .meta({ title: "Recipients" }),
      subjectPrefix: z
        .string()
        .max(60, "Keep it under 60 characters")
        .default("Night Shift: ")
        .describe("Text put in front of every subject line, so the notices are easy to spot or filter. Clear it for no prefix.")
        .meta({ title: "Subject starts with" }),
      /** A server on this machine or the local network (a relay). Plain "none" needs it. */
      allowPrivate: z
        .boolean()
        .default(false)
        .describe("Turn on to use a mail server on this computer or your local network. Needed for an unencrypted connection; leave it off for internet mail services.")
        .meta({ title: "Allow a local mail server" }),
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
      tools: emailTools,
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
