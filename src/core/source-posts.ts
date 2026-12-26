import { randomUUID } from "node:crypto";
import type { UndoCall } from "../sdk/index.js";
import { type StepOut, isTest } from "./engine-common.js";
import type { Grantee } from "./gateway.js";
import type { Step } from "./graph.js";
import { fillTemplate } from "./rules.js";
import { cant } from "./step-errors.js";
import { type WorkRow, scrub, type NeedsRow } from "./store.js";
import type { Engine } from "./engine.js";

/** How often the source of a waiting question is read for replies: in its first hour, then after; and how long to leave it after a failure. */
export const ANSWERS_EVERY_MS = 60_000;
const ANSWERS_LATER_MS = 5 * 60_000;
const ANSWERS_RETRY_MS = 5 * 60_000;
/** The longest reply taken as an answer. */
const ANSWER_MAX = 20_000;
/** Starts what Night Shift posts about a question, so it is never read as somebody's answer. */
const askMark = (token: string) => `<!-- night-shift:ask ${token} -->`;

/** Test items (Run a test item) are marked as such when they are made; a source's own ref can start with anything. */
/**
 * The choice a reply makes, and its note. With one choice any reply makes it, and all of it is the
 * note. With several, the first line must start with one: alone, or set off by punctuation.
 */
export function replyChoice(text: string, choices: string[]): { choice: string | null; text: string } {
  const body = text.trim().slice(0, ANSWER_MAX);
  if (!body) return { choice: null, text: "" };
  if (choices.length === 1) return { choice: choices[0]!, text: body };
  const start = body.replace(/^[\s*_`"'-]+/, "");
  for (const c of [...choices].sort((a, b) => b.length - a.length)) {
    if (start.slice(0, c.length).toLowerCase() !== c.toLowerCase()) continue;
    const rest = start.slice(c.length);
    if (!/^(\s*$|[ \t]*\r?\n|[*_`"'.,:;!)]|\s+[-–—])/.test(rest)) continue;
    return { choice: c, text: rest.replace(/^[\s*_`"'.,:;!)–—-]+/, "").trim() };
  }
  return { choice: null, text: body };
}

/** What Night Shift writes where an item came from: replies, questions also asked there and their answers, reactions, and the mark on a blocked issue. One part of the engine (engine.ts), which it reaches as `e`. */
export class SourcePosts {

  // ───────────────────────── questions also asked on the source ─────────────────────────

  /** Questions being posted or read on their source right now, and when each is due again. */
  private askSyncing = new Set<number>();
  askDue = new Map<number, number>();

  constructor(private readonly e: Engine) {}

  async replyToSource(w: WorkRow, step: Step, sr: number): Promise<StepOut> {
    const env = this.e.env(w);
    const tpl = (step.input as { text?: string } | undefined)?.text ?? "{{result}}";
    const text = fillTemplate(tpl, env.path).trim();
    if (!text) throw cant("Reply to source has nothing to say: its text came out empty");
    this.e.runs.noteInput(sr, { reply: { connector: w.origin_connector, ref: w.origin_ref, text } });
    return { kind: "output", output: "done", result: await this.postToSource(w, text, "reply", sr) };
  }

  private sourceOf(w: WorkRow) {
    return { ref: w.origin_ref, url: w.origin_url ?? undefined, data: w.origin_data ? JSON.parse(w.origin_data) : undefined };
  }

  /** Replies on the item's source, logged and recorded as something this item made. Cancelling takes a reply back, but never a question or its answer: they're the record of what was decided. */
  private async postToSource(w: WorkRow, text: string, title: string, sr?: number): Promise<unknown> {
    const impl = await this.e.gateway.instance(w.origin_connector, w.pipeline);
    if (!impl.reply) throw cant(`Items from "${w.origin_connector}" can't be replied to`);
    const origin = this.sourceOf(w);
    const started = Date.now();
    let result: unknown;
    const wrote = this.e.own.begin({ connector: w.origin_connector, tool: "reply", input: { ref: w.origin_ref, text }, workId: w.id });
    try {
      result = await impl.reply(origin, text);
      wrote({ result });
    } catch (e) {
      wrote({ error: e });
      this.e.intake.logToolSafe({ workId: w.id, stepRun: sr, connector: w.origin_connector, tool: "reply", access: "write", input: { ref: w.origin_ref, text }, ok: false, error: (e as Error).message, ms: Date.now() - started });
      throw this.e.gateway.markError(w.origin_connector, e, { write: true });
    }
    // Logged apart from the reply: a problem saving the log must not look like a reply that failed.
    this.e.intake.logToolSafe({ workId: w.id, stepRun: sr, connector: w.origin_connector, tool: "reply", access: "write", input: { ref: w.origin_ref, text }, result: scrub(result), ok: true, ms: Date.now() - started });
    this.noteReply(w, result, title);
    return result;
  }

  /** Records a reply on the source as something this item made. */
  private noteReply(w: WorkRow, result: unknown, title: string) {
    const r = result as { ref?: unknown; url?: string; undo?: UndoCall } | null;
    if (r && (typeof r.ref === "string" || typeof r.ref === "number")) {
      const ref = String(r.ref);
      this.e.store.tx(() => {
        if (ref !== w.origin_ref) this.e.runs.noteCreated(w.pipeline, w.origin_connector, ref, w.id);
        this.e.undo.recordCreated(w.id, { connector: w.origin_connector, ref, url: r.url, title, role: "reply", created: true, ...(r.undo && title === "reply" ? { undo: r.undo } : {}) });
      });
    }
  }

  /** Posts waiting questions (and answers given here) on their source, and takes replies there as answers. */
  syncAsks(now: number) {
    const rows = this.e.store.needsOnSource();
    const ids = new Set(rows.map((n) => n.id));
    for (const id of this.askDue.keys()) if (!ids.has(id)) this.askDue.delete(id);
    for (const n of rows) {
      if (this.askSyncing.has(n.id) || (this.askDue.get(n.id) ?? 0) > now) continue;
      this.askSyncing.add(n.id);
      this.askDue.set(n.id, now + (now - n.created_at < 3_600_000 ? ANSWERS_EVERY_MS : ANSWERS_LATER_MS));
      this.e.track(
        this.syncAsk(n.id)
          .catch((e) => this.askSyncFailed(n.id, e as Error))
          .finally(() => this.askSyncing.delete(n.id)),
      );
    }
  }

  private askSyncFailed(id: number, e: Error) {
    this.askDue.set(id, this.e.clock() + ANSWERS_RETRY_MS);
    const src = this.e.store.needsSource(id);
    const n = this.e.store.needs(id);
    if (!src || !n) return;
    // Said once, not at every try.
    if (src.error !== e.message) this.e.store.event(n.work_id, "error", `Couldn't ${!src.ref ? "ask" : src.echo ? "post your answer" : "read the replies"} on ${this.e.store.work(n.work_id)?.origin_ref}: ${e.message}. Trying again every 5 minutes.`);
    const giveUp = src.echo && n.resolved_at !== null && this.e.clock() - n.resolved_at > 86_400_000;
    if (giveUp) this.e.store.event(n.work_id, "error", "Gave up posting your answer there after a day.");
    this.e.store.setNeedsSource(id, { ...src, error: e.message, ...(giveUp ? { echo: undefined } : {}) });
    this.e.publish("needs.changed", { id, workId: n.work_id });
  }

  /**
   * Posts a question or its answer on the source, once: each carries a mark of its own, noted before
   * it's sent, and after a try that failed or was cut off, that mark is looked for first.
   */
  private async postOnce(id: number, w: WorkRow, text: string, kind: "question" | "answer"): Promise<unknown> {
    const src = this.e.store.needsSource(id)!;
    const tried = src.posting?.[kind];
    if (tried) {
      const impl = await this.e.gateway.instance(w.origin_connector, w.pipeline);
      const found = await impl.findReply?.(this.sourceOf(w), askMark(tried));
      if (found) {
        this.e.own.begin({ connector: w.origin_connector, tool: "reply", input: { ref: w.origin_ref, text }, workId: w.id })({ result: found });
        this.e.runs.logTool({ workId: w.id, connector: w.origin_connector, tool: "reply", access: "write", input: { ref: w.origin_ref, text }, result: { ...found, existing: true }, ok: true, ms: 0 });
        this.noteReply(w, found, kind);
        return found;
      }
    }
    const token = tried ?? randomUUID();
    if (!tried) this.e.store.setNeedsSource(id, { ...src, posting: { ...src.posting, [kind]: token } });
    return this.postToSource(w, `${askMark(token)}\n${text}`, kind);
  }

  private async syncAsk(id: number) {
    const n = this.e.store.needs(id)!;
    const w = this.e.mustWork(n.work_id);
    if (!this.e.store.needsSource(id)!.ref) {
      const r = (await this.postOnce(id, w, this.askText(n), "question")) as { ref?: unknown; url?: string } | null;
      if (typeof r?.ref !== "string") throw new Error("the question was posted, but the connection didn't say where");
      // Read again: it may have been answered here while it was being posted.
      this.e.store.setNeedsSource(id, { ...this.e.store.needsSource(id)!, ref: r.ref, url: r.url, after: r.ref, error: undefined, posting: undefined });
      this.e.publish("needs.changed", { id, workId: w.id });
    }
    const src = this.e.store.needsSource(id)!;
    if (src.echo) {
      await this.postOnce(id, w, src.echo, "answer");
      this.e.store.setNeedsSource(id, { ...src, echo: undefined, error: undefined, posting: undefined });
      return;
    }
    // A reply doesn't set a stopped or paused pipeline going; it's read once the pipeline runs again.
    const p = this.e.store.getConfig("pipeline", w.pipeline);
    if (this.e.store.needs(id)?.status !== "open" || this.e.onHold(p) || (!p?.running && !w.force)) return;
    const impl = await this.e.gateway.instance(w.origin_connector, w.pipeline);
    if (!impl.answers) throw new Error(`replies on items from "${w.origin_connector}" can't be read`);
    const replies = await impl.answers(this.sourceOf(w), src.after!);
    if (src.error) this.e.store.setNeedsSource(id, { ...this.e.store.needsSource(id)!, error: undefined });
    const choices = n.choices ? (JSON.parse(n.choices) as string[]) : [];
    for (const r of replies) {
      if (this.e.stopping || this.e.store.needs(id)?.status !== "open") return;
      const a = this.ownComment(r) ? null : replyChoice(r.text, choices);
      if (a?.choice) {
        // While a chat with the build is under way it can't be answered: the next check takes this reply.
        if (this.e.chatting.has(w.id) || this.e.held.has(w.id)) return;
        this.e.answer(id, { choice: a.choice, ...(a.text ? { text: a.text } : {}) }, { by: r.by, at: r.at, url: r.url });
        return;
      }
      this.e.store.setNeedsSource(id, { ...this.e.store.needsSource(id)!, after: r.ref });
      if (a) this.e.store.event(w.id, "note", `${r.by} commented on ${w.origin_ref} without choosing one of: ${choices.join(", ")}. Still waiting.`);
    }
  }

  /** Whether Night Shift posted this comment itself. Its sign-in may be the owner's own, so the author doesn't tell. */
  private ownComment(r: { ref: string; text: string }): boolean {
    const cid = Number(/#comment-(\d+)$/.exec(r.ref)?.[1]);
    return r.text.trimStart().startsWith("<!--") || (!!cid && this.e.own.comments(r.ref.replace(/#comment-\d+$/, ""), cid).length > 0);
  }

  /** The comment that asks a question: the question, what to check, its options, and how to answer. */
  private askText(n: NeedsRow): string {
    const choices = n.choices ? (JSON.parse(n.choices) as string[]) : [];
    const d = this.e.builds.askDetails(n.id);
    const how =
      choices.length > 1
        ? `Start your reply with one of these, then add a note if you like:\n\n${choices.map((c) => `- **${c}**`).join("\n")}`
        : "Reply with your answer.";
    return [
      n.question,
      ...(d?.checklist.length ? [`Check:\n\n${d.checklist.map((c) => `- ${c}`).join("\n")}`] : []),
      ...(d?.questions?.length ? [d.questions.map((q, i) => `${i + 1}. ${q.question}${q.options.length ? ` (${q.options.join(" / ")})` : ""}`).join("\n")] : []),
      "---",
      how,
      `The first ${choices.length > 1 ? "such " : ""}reply from someone who can write to this repo is taken as the answer. It can also be answered in Night Shift, under Needs you.`,
    ].join("\n\n");
  }

  /**
   * Mark blocked: with `on`, first links those issues as blocking the item's source issue; then reads
   * what blocks it. With an open blocker the item is marked, and ends on `blocked`: its trigger runs
   * it again as a new item once they're all closed. Without one it goes on from `not blocked`.
   */
  async markBlocked(w: WorkRow, step: Step, sr: number, signal: AbortSignal): Promise<StepOut> {
    if (isTest(w)) return { kind: "output", output: "blocked", note: "Test item: not marked blocked" };
    const type = this.e.d.registry.connectors.get(this.e.store.getConfig("connector", w.origin_connector)?.type ?? "");
    const seen = this.e.store.seen(w.pipeline, w.origin_connector, w.origin_ref);
    if (!type?.blockable || !seen || seen.work_id !== w.id || !seen.trigger) throw cant("Mark blocked works only on items a GitHub or Azure DevOps trigger took");
    const env = this.e.env(w);
    const raw = (step.input as { on?: unknown } | undefined)?.on;
    const on = (Array.isArray(raw) ? raw : raw === undefined || raw === null || raw === "" ? [] : [raw])
      .flatMap((x) => fillTemplate(String(x), env.path).split(/[\s,]+/))
      .map((x) => x.trim())
      .filter(Boolean);
    if (on.length) {
      const input = { ref: w.origin_ref, relation: "blocked_by", to: on };
      this.e.runs.noteInput(sr, { tool: `${w.origin_connector}/link_issues`, call: scrub(input) });
      const grantee: Grantee = { id: step.id, name: step.name, grants: [{ connector: w.origin_connector, access: "write" }] };
      const result = await this.e.gateway.call({ worker: grantee, workId: w.id, pipeline: w.pipeline, stepRun: sr, signal }, w.origin_connector, "link_issues", input);
      await this.e.recordResult(w, w.origin_connector, "link_issues", input, result);
    }
    const impl = await this.e.gateway.instance(w.origin_connector, w.pipeline);
    if (!impl.blockers) throw cant(`Items from "${w.origin_connector}" can't be marked blocked`);
    const started = Date.now();
    let r: Awaited<ReturnType<NonNullable<typeof impl.blockers>>>;
    try {
      r = await impl.blockers(w.origin_ref);
    } catch (e) {
      this.e.intake.logToolSafe({ workId: w.id, stepRun: sr, connector: w.origin_connector, tool: "blockers", access: "read", input: { ref: w.origin_ref }, ok: false, error: (e as Error).message, ms: Date.now() - started });
      throw this.e.gateway.markError(w.origin_connector, e, { write: false });
    }
    this.e.intake.logToolSafe({ workId: w.id, stepRun: sr, connector: w.origin_connector, tool: "blockers", access: "read", input: { ref: w.origin_ref }, result: scrub(r), ok: true, ms: Date.now() - started });
    const open = r.by.filter((b) => b.state !== "closed").map((b) => b.ref);
    if (!open.length) return { kind: "output", output: "not blocked", result: r };
    let marked = false;
    this.e.store.tx(() => {
      // A cancel that landed during the awaits wins.
      if (this.e.store.work(w.id)?.stage === "cancelled") return;
      marked = this.e.store.markBlocked(w.pipeline, w.origin_connector, w.origin_ref, w.id, open, this.e.clock());
    });
    if (!marked) return { kind: "output", output: "blocked", result: r, note: "Not marked blocked: it was cancelled or taken again meanwhile" };
    return { kind: "output", output: "blocked", result: r, note: `Blocked by ${open.join(", ")}: it runs again once they're closed, when its trigger sees it.` };
  }

  /** Adds (or removes) an emoji reaction on the message the item came from. */
  async reactToSource(w: WorkRow, step: Step, sr: number): Promise<StepOut> {
    const inp = (step.input ?? {}) as { emoji?: string; remove?: boolean };
    const emoji = fillTemplate(String(inp.emoji ?? ""), this.e.env(w).path)
      .trim()
      .replace(/^:+|:+$/g, "");
    if (!emoji) throw cant("React to source has no emoji: its emoji came out empty");
    const remove = !!inp.remove;
    const impl = await this.e.gateway.instance(w.origin_connector, w.pipeline);
    if (!impl.react) throw cant(`Items from "${w.origin_connector}" can't take an emoji reaction`);
    const origin = { ref: w.origin_ref, url: w.origin_url ?? undefined, data: w.origin_data ? JSON.parse(w.origin_data) : undefined };
    const tool = remove ? "unreact" : "react";
    this.e.runs.noteInput(sr, { [tool]: { connector: w.origin_connector, ref: w.origin_ref, emoji } });
    const started = Date.now();
    let result: unknown;
    try {
      result = await impl.react(origin, emoji, { remove });
      this.e.runs.logTool({ workId: w.id, stepRun: sr, connector: w.origin_connector, tool, access: "write", input: { ref: w.origin_ref, emoji }, result: scrub(result), ok: true, ms: Date.now() - started });
    } catch (e) {
      this.e.runs.logTool({ workId: w.id, stepRun: sr, connector: w.origin_connector, tool, access: "write", input: { ref: w.origin_ref, emoji }, ok: false, error: (e as Error).message, ms: Date.now() - started });
      throw this.e.gateway.markError(w.origin_connector, e, { write: true, repeatable: true });
    }
    // A reaction is no item of its own (no echo guard), but it's recorded so Cancel can take it away.
    const r = result as { ref?: unknown; undo?: UndoCall } | null;
    if (r && typeof r.ref === "string" && r.undo) this.e.undo.recordCreated(w.id, { connector: w.origin_connector, ref: r.ref, title: `:${emoji}:`, role: "reaction", created: true, undo: r.undo });
    return { kind: "output", output: "done", result };
  }
}
