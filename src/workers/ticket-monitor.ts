import { createHash } from "node:crypto";
import { defineWorker, type Ctx, type MonitorOutcome, type WorkView } from "../sdk/index.js";

/**
 * Ticket monitor: after a reply is delivered, watches the Freshdesk ticket or Slack thread.
 *
 * - The reporter writes again → `rework` with their message, so the reply builder resumes its
 *   session and drafts the next answer.
 * - The Freshdesk ticket is resolved or closed → done.
 * - Nobody answers within `waitDays` → done.
 *
 * Only messages after our last one in the ticket or thread count (or, when there is none, after
 * the first check of the delivered reply).
 */

interface Cfg {
  waitDays: number;
  /** Slack: count replies from anyone in the thread, not only the person who started it. */
  anyone: boolean;
}

export default defineWorker({
  kind: "worker",
  name: "ticket-monitor",
  title: "Ticket monitor",
  role: "monitor",
  description: "Watches a Freshdesk ticket or Slack thread after a reply, and sends the work back when the reporter answers.",
  configSchema: (z) =>
    z.object({
      waitDays: z
        .number()
        .min(0.01, "Use more than 0 days.")
        .max(90, "Use 90 days or fewer.")
        .default(7)
        .describe("How long to keep watching for an answer after the reply, in days; part of a day is fine, such as 0.5. When no answer comes in that time, the work is done.")
        .meta({ title: "Days to wait for an answer" }),
      anyone: z
        .boolean()
        .default(false)
        .describe("For Slack: a reply from anyone in the thread sends the work back for a new answer. Off: only replies from the person who started the thread count. Freshdesk tickets always count the customer's replies.")
        .meta({ title: "Count replies from anyone (Slack)" }),
    }),
  presets: [{ name: "watch-replies", title: "Watch for the reporter's answer", config: {}, accepts: [{ type: "text-reply" }] }],
  async check(work, ctx) {
    const c = ctx.worker.config as Cfg;
    const conn = ctx.connectors.list().find((x) => x.id === work.origin.connector);
    if (!conn) throw new Error(`This monitor has no grant for connector "${work.origin.connector}"`);

    // One starting point per delivered reply, so a reworked reply starts a fresh watch.
    const replyKey = createHash("sha1").update(JSON.stringify(work.result?.data ?? null)).digest("hex").slice(0, 12);
    let since = ctx.state.get<{ reply: string; at: number }>("since");
    if (!since || since.reply !== replyKey) {
      since = { reply: replyKey, at: Date.now() };
      ctx.state.set("since", since);
    }

    const out = conn.type === "freshdesk" ? await freshdesk(work, ctx, since.at) : conn.type === "slack" ? await slack(work, ctx, since.at, c.anyone) : null;
    if (!out) throw new Error(`The ticket monitor can't watch ${conn.type} connectors`);
    if (out.kind !== "wait") return out;
    if (Date.now() - since.at > c.waitDays * 86_400_000) return { kind: "done", outcome: `No answer in ${c.waitDays} days.` };
    return { kind: "wait" }; // the worker's interval
  },
});

const quote = (t: string) => (t.length > 4000 ? `${t.slice(0, 4000)}…` : t);

async function freshdesk(work: WorkView, ctx: Ctx, since: number): Promise<MonitorOutcome> {
  const h = ctx.connectors.get(work.origin.connector);
  const ticketId = Number(work.origin.ref);
  const t = await h.call<{ status: number }>("get_ticket", { ticketId });
  const convs = await h.call<{ incoming: boolean; private: boolean; createdAt: string; body: string }[]>("list_conversations", { ticketId });
  // Count what the customer wrote after our last message (the delivered note or reply).
  const ours = convs.filter((x) => !x.incoming).map((x) => Date.parse(x.createdAt));
  const after = ours.length ? Math.max(...ours) : since;
  const fresh = convs.filter((x) => x.incoming && !x.private && Date.parse(x.createdAt) > after);
  if (fresh.length) return { kind: "rework", reason: `The customer replied on ticket #${ticketId}:\n\n${quote(fresh.map((x) => x.body).join("\n\n---\n\n"))}` };
  if (t.status === 4 || t.status === 5) return { kind: "done", outcome: `Ticket #${ticketId} is ${t.status === 4 ? "resolved" : "closed"}.` };
  return { kind: "wait" };
}

async function slack(work: WorkView, ctx: Ctx, since: number, anyone: boolean): Promise<MonitorOutcome> {
  const h = ctx.connectors.get(work.origin.connector);
  const i = work.origin.ref.indexOf(":");
  const channel = work.origin.ref.slice(0, i);
  const threadTs = work.origin.ref.slice(i + 1);
  const msgs = await h.call<{ ts: string; user: string | null; bot: boolean; text: string }[]>("read_thread", { channel, threadTs });
  const reporter = msgs[0]?.user ?? null;
  const ours = msgs.filter((m) => m.bot).map((m) => Number(m.ts) * 1000);
  const after = ours.length ? Math.max(...ours) : since;
  const fresh = msgs.slice(1).filter((m) => !m.bot && Number(m.ts) * 1000 > after && (anyone || m.user === reporter));
  if (fresh.length) return { kind: "rework", reason: `New reply in the Slack thread:\n\n${quote(fresh.map((m) => m.text).join("\n\n---\n\n"))}` };
  return { kind: "wait" };
}
