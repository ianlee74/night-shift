import { createHash } from "node:crypto";
import { defineWorker, type Ctx, type DeliverOutcome, type ProposedAction, type WorkView } from "../sdk/index.js";

/**
 * Reply outlet: posts a builder's `text-reply` back where the work came from (or to a chosen
 * connector), then marks the origin done.
 *
 * - Freshdesk: a **private note** by default. A public reply always goes to Needs you for approval
 *   first, unless `freshdesk.as` is "reply" and `autoPost` is on. Optionally sets the ticket status.
 * - Slack: a thread reply, **drafted for approval** unless `autoPost` is on; then a ✅ reaction.
 * - MCP (or any other connector): `other.tool` with `other.input`, where strings may use
 *   {{text}}, {{ref}}, {{title}} and {{url}}. Always approved first unless `autoPost` is on.
 *
 * The approved write is run by Night Shift itself (the approval's action), so the outlet never
 * posts the same reply twice; follow-ups (status, reaction) run once each.
 */

interface Cfg {
  connector?: string;
  autoPost: boolean;
  freshdesk: { as: "note" | "reply"; status?: "open" | "pending" | "resolved" | "closed" };
  slack: { doneReaction?: string };
  other?: { tool: string; input: Record<string, unknown> };
}

export default defineWorker({
  kind: "worker",
  name: "reply-outlet",
  title: "Reply outlet",
  role: "outlet",
  description: "Posts a drafted reply to Freshdesk, Slack or an MCP connector: a private note or an approved reply.",
  configSchema: (z) =>
    z.object({
      connector: z
        .string()
        .optional()
        .describe("Which connector to post the reply through. Empty: the connector the work came from.")
        .meta({ title: "Post through" }),
      autoPost: z
        .boolean()
        .default(false)
        .describe("Post replies without asking you. Off: public Freshdesk replies, Slack replies and replies through other connectors wait in Needs you for your approval. A Freshdesk private note is added without asking either way.")
        .meta({ title: "Post without asking me" }),
      freshdesk: z
        .object({
          as: z
            .enum(["note", "reply"])
            .default("note")
            .describe("How the reply goes on a Freshdesk ticket. A public reply is emailed to the customer and can't be taken back.")
            .meta({ title: "Post as", options: { note: "A private note for your team", reply: "A public reply to the customer" } }),
          status: z
            .enum(["open", "pending", "resolved", "closed"])
            .optional()
            .describe("Set the ticket to this status after posting. Empty: the status is left as it is.")
            .meta({ title: "Then set the ticket to", options: { open: "Open", pending: "Pending", resolved: "Resolved", closed: "Closed" } }),
        })
        .default({ as: "note" })
        .describe("Settings used when the reply goes to a Freshdesk ticket.")
        .meta({ title: "Freshdesk" }),
      slack: z
        .object({
          doneReaction: z
            .string()
            .optional()
            .describe("The emoji to react with on the thread's first message once the reply is posted, by its Slack name without colons, such as white_check_mark for a green check. Empty: no reaction.")
            .meta({ title: "Reaction when done" }),
        })
        .default({ doneReaction: "white_check_mark" })
        .describe("Settings used when the reply goes to a Slack thread.")
        .meta({ title: "Slack" }),
      other: z
        .object({
          tool: z
            .string()
            .min(1, "Name the connector's tool that posts the reply.")
            .describe("The name of the connector's tool that posts a reply, as the connector lists it.")
            .meta({ title: "Tool" }),
          input: z
            .record(z.string(), z.unknown().describe("A value for that detail. Text may include {{text}}, {{ref}}, {{title}} or {{url}}."))
            .describe("The details that tool needs, by name. In any text you can put {{text}} for the reply, {{ref}} for the item's id, {{title}} for the work's title and {{url}} for the item's link.")
            .meta({ title: "Tool details" }),
        })
        .optional()
        .describe("For connectors other than Freshdesk and Slack: which tool posts the reply and what to give it. Needed to post through such a connector; ignored for Freshdesk and Slack.")
        .meta({ title: "Other connectors" }),
    }),
  presets: [
    {
      name: "private-note",
      title: "Freshdesk private note",
      description: "Adds the draft to the ticket as a private note for an agent to send.",
      config: { freshdesk: { as: "note" } },
      accepts: [{ type: "text-reply" }],
    },
    {
      name: "slack-approved",
      title: "Slack reply after approval",
      description: "Replies in the thread once you approve the draft, then reacts with ✅.",
      config: { slack: { doneReaction: "white_check_mark" } },
      accepts: [{ type: "text-reply" }],
    },
  ],
  /** Puts a Freshdesk ticket's status back; posted notes and Slack replies are undone from their links. */
  async undo(_work, ctx) {
    const s = ctx.state.get<{ connector: string; ticketId: number; status: string }>("statusBefore");
    if (!s) return [];
    try {
      await ctx.connectors.get(s.connector).call("update_ticket", { ticketId: s.ticketId, status: s.status });
      return [`put ticket #${s.ticketId} back to ${s.status}`];
    } catch (e) {
      return [`couldn't put ticket #${s.ticketId} back to ${s.status}: ${(e as Error).message}`];
    }
  },
  async deliver(work, ctx) {
    const c = ctx.worker.config as Cfg;
    const data = (work.result?.data ?? {}) as { text?: string };
    const text = data.text?.trim();
    if (!text) throw new Error("The work's result has no reply text");
    const id = c.connector || work.origin.connector;
    const conn = ctx.connectors.list().find((x) => x.id === id);
    if (!conn) throw new Error(`This outlet has no grant for connector "${id}"`);
    const ref = c.connector && c.connector !== work.origin.connector ? (work.links.find((l) => l.connector === id)?.ref ?? null) : work.origin.ref;
    if (!ref) throw new Error(`The work has no item in connector "${id}" to reply to`);

    switch (conn.type) {
      case "freshdesk":
        return freshdesk(work, ctx, c, id, ref, text);
      case "slack":
        return slack(work, ctx, c, id, ref, text);
      default:
        return other(work, ctx, c, id, ref, text);
    }
  },
});

/** The answer to this step's approval, if there is one. */
function approval(ctx: Ctx) {
  return [...ctx.answers].reverse().find((a) => a.approved !== undefined);
}

function ask(question: string, action: ProposedAction): DeliverOutcome {
  return { kind: "needs_you", question, actions: [action] };
}

const STATUS_NAME: Record<number, string> = { 2: "open", 3: "pending", 4: "resolved", 5: "closed" };

function slackPosted(ctx: Ctx, id: string, channel: string, r: unknown) {
  const ts = (r as { ts?: string } | undefined)?.ts;
  if (ts) ctx.created({ connector: id, ref: `${channel}:${ts}`, title: "Slack reply", role: "reply", undo: { tool: "delete_message", input: { channel, ts }, summary: "Delete the Slack reply" } });
}

/** `once` keys per reply, so a reworked reply is posted again. */
const key = (t: string) => createHash("sha1").update(t).digest("hex").slice(0, 12);
const preview = (t: string) => (t.length > 140 ? `${t.slice(0, 140)}…` : t);

async function freshdesk(work: WorkView, ctx: Ctx, c: Cfg, id: string, ref: string, text: string): Promise<DeliverOutcome> {
  const h = ctx.connectors.get(id);
  const ticketId = Number(ref);
  let posted: string;
  if (c.freshdesk.as === "reply") {
    const input = { ticketId, body: text };
    if (!c.autoPost) {
      const a = approval(ctx);
      if (!a) return ask(`Send this reply to the customer on ticket #${ticketId}?\n\n${text}`, { connector: id, tool: "reply", input, summary: `Reply on ticket #${ticketId}: "${preview(text)}"` });
      if (!a.approved) return { kind: "done", outcome: "The reply wasn't approved; nothing was sent." };
    } else await ctx.once(`post:${key(text)}`, () => h.call("reply", input));
    // An email to the customer can't be unsent, so a cancel lists it for you instead.
    ctx.created({ connector: id, ref: `${ticketId}:reply:${key(text)}`, title: `Reply sent to the customer on ticket #${ticketId}`, role: "reply" });
    posted = "replied to the customer";
  } else {
    const n = await ctx.once(`post:${key(text)}`, () => h.call<{ id: number }>("add_note", { ticketId, body: text, private: true }));
    if (n?.id) ctx.created({ connector: id, ref: `${ticketId}:note:${n.id}`, title: `Private note on ticket #${ticketId}`, role: "note", undo: { tool: "delete_note", input: { noteId: n.id }, summary: `Delete the note on ticket #${ticketId}` } });
    posted = "added a private note";
  }
  if (c.freshdesk.status) {
    const before = await ctx.once(`status-before:${key(text)}`, () => h.call<{ status: number }>("get_ticket", { ticketId }).catch(() => null));
    const was = before ? STATUS_NAME[before.status] : undefined;
    if (was && !ctx.state.get("statusBefore")) ctx.state.set("statusBefore", { connector: id, ticketId, status: was });
    await ctx.once(`status:${key(text)}`, () => h.call("update_ticket", { ticketId, status: c.freshdesk.status }));
  }
  return { kind: "done", outcome: `Ticket #${ticketId}: ${posted}${c.freshdesk.status ? `, status ${c.freshdesk.status}` : ""}.` };
}

async function slack(work: WorkView, ctx: Ctx, c: Cfg, id: string, ref: string, text: string): Promise<DeliverOutcome> {
  const h = ctx.connectors.get(id);
  const i = ref.indexOf(":");
  const channel = ref.slice(0, i);
  const threadTs = ref.slice(i + 1);
  const input = { channel, threadTs, text };
  if (!c.autoPost) {
    const a = approval(ctx);
    if (!a) return ask(`Reply in the Slack thread "${work.title}"?\n\n${text}`, { connector: id, tool: "reply_in_thread", input, summary: `Reply in Slack thread: "${preview(text)}"` });
    if (!a.approved) return { kind: "done", outcome: "The reply wasn't approved; nothing was posted." };
    slackPosted(ctx, id, channel, a.results?.[0]);
  } else slackPosted(ctx, id, channel, await ctx.once(`post:${key(text)}`, () => h.call("reply_in_thread", input)));
  const done = c.slack.doneReaction;
  if (done) {
    const r = await ctx.once(`reaction:${key(text)}`, () => h.call<{ already?: boolean }>("add_reaction", { channel, ts: threadTs, name: done }));
    if (!r?.already) ctx.created({ connector: id, ref: `${channel}:${threadTs}:${done}`, title: `:${done}: reaction`, role: "reaction", undo: { tool: "remove_reaction", input: { channel, ts: threadTs, name: done }, summary: `Remove the :${done}: reaction` } });
  }
  return { kind: "done", outcome: "Replied in the Slack thread." };
}

async function other(work: WorkView, ctx: Ctx, c: Cfg, id: string, ref: string, text: string): Promise<DeliverOutcome> {
  if (!c.other) throw new Error(`Set "other.tool" and "other.input" to post replies through connector "${id}"`);
  const vars: Record<string, string> = { text, ref, title: work.title, url: work.origin.url ?? "" };
  const fill = (v: unknown): unknown =>
    typeof v === "string" ? v.replace(/\{\{(\w+)\}\}/g, (m, k: string) => vars[k] ?? m) : Array.isArray(v) ? v.map(fill) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)])) : v;
  const input = fill(c.other.input);
  if (!c.autoPost) {
    const a = approval(ctx);
    if (!a) return ask(`Post this reply through ${id}?\n\n${text}`, { connector: id, tool: c.other.tool, input, summary: `${id}.${c.other.tool}: "${preview(text)}"` });
    if (!a.approved) return { kind: "done", outcome: "The reply wasn't approved; nothing was posted." };
  } else await ctx.once(`post:${key(text)}`, () => ctx.connectors.get(id).call(c.other!.tool, input));
  ctx.created({ connector: id, ref: `${c.other.tool}:${key(text)}`, title: `Reply posted through ${id}.${c.other.tool}`, role: "reply" });
  return { kind: "done", outcome: `Posted through ${id}.` };
}
