import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { ConnectorImpl, IntakeItem, CallOrigin, Link } from "../sdk/index.js";
import { nextSlot, lastSlot } from "../shared/schedule.js";
import { ProviderBlocked } from "./ai.js";
import { FORCE, writeShape } from "./engine-common.js";
import { type Trigger, type PipelineConfig, scheduled, targets, flattenSubpipelines } from "./graph.js";
import type { OwnWrite } from "./own-writes.js";
import { connectorUse } from "./projects.js";
import { pick, fillTemplate, fillValue, testRule } from "./rules.js";
import { Runs } from "./runs.js";
import { outageOf, marksOf } from "./step-errors.js";
import { scrub, FINAL, type WorkRow, type Stage } from "./store.js";
import { normalize } from "./validate.js";
import type { Engine } from "./engine.js";

/** How long after a cancel a trigger still skips an issue the cancelled item opened and closed again. */
const UNDONE_GRACE_MS = 15 * 60_000;

const ORDER_KEYS = ["sort", "priorityLabels"];

/** A trigger's query as the scope hash sees it: without the order-only keys. A query without them is returned as is, so it hashes as before. */
export function scopeQuery(query: unknown): unknown {
  if (query === null || typeof query !== "object" || Array.isArray(query)) return query ?? null;
  if (!ORDER_KEYS.some((k) => k in query)) return query;
  return Object.fromEntries(Object.entries(query).filter(([k]) => !ORDER_KEYS.includes(k)));
}

/** When a trigger next checks for work (it may already be due: at or before `now`); null if never. */
export function nextCheck(t: Trigger, last: number | null, now: number): number | null {
  if (t.kind === "connector") return last === null ? now : last + t.intervalSec * 1000;
  if (t.everySec) return last === null ? now : last + t.everySec * 1000;
  if (!t.at.length) return null;
  return nextSlot(t, now);
}

/** Whether a trigger should run now. */
export function isDue(t: Trigger, last: number | null, now: number): boolean {
  if (t.kind === "connector") return last === null || now >= last + t.intervalSec * 1000;
  if (t.everySec) return last === null || now >= last + t.everySec * 1000;
  if (!t.at.length) return false;
  if (last === null) return false;
  const slot = lastSlot(t, now);
  return slot !== null && slot > last;
}

/** The most a trigger is checked early so its call can be shared with another trigger's. */
export const ALIGN_MAX_MS = 120_000;

/** Whether a polling trigger isn't due yet but will be within half its interval (at most ALIGN_MAX_MS). */
export function isDueSoon(t: Trigger, last: number | null, now: number): boolean {
  if (t.kind !== "connector" || last === null || isDue(t, last, now)) return false;
  const every = t.intervalSec * 1000;
  return now >= last + every - Math.min(every / 2, ALIGN_MAX_MS);
}

/** The longest wait between two tries of a schedule whose service can't be reached. */
const SCHEDULE_RETRY_MAX_MS = 15 * 60_000;
/** How soon a trigger that left work at the source for want of space is checked again, once there is some. */
const LEFT_AGAIN_MS = 30_000;
/** The least time between two reads of what blocks an item marked blocked (a trigger's longer interval wins). */
export const BLOCKED_RECHECK_MS = 5 * 60_000;
/** The most blocker reads one check of a trigger makes. */
export const BLOCKED_PER_POLL = 20;

/** How items come in: triggers and when they're due, who wrote what (the trust gate), schedules, AI triggers, and running an item again. One part of the engine (engine.ts), which it reaches as `e`. */
export class Intake {
  private readonly polling = new Set<string>();
  /** AI triggers ("pipeline:trigger") waiting on a held provider or budget, and when it lifts. In memory only. */
  private readonly aiHeldUntil = new Map<string, number>();
  /** Triggers ("pipeline:trigger") checked early to share a call, and when: such a trigger isn't pulled early again until it has had a check of its own. */
  private readonly earlyAt = new Map<string, number>();

  /** Schedules whose service couldn't be reached: how often they were tried, and when to try again. */
  private readonly scheduleRetry = new Map<string, { tries: number; at: number }>();

  /** Per trigger ("pipeline:trigger"): what its last check skipped because the authors can't write to the repo. */
  private readonly skipped = new Map<string, { count: number; refs: string[]; sample: { ref: string; author: string; repo: string }[] }>();

  /** Refs already reported on Needs attention as skipped, by trigger. */
  private readonly reportedSkips = new Map<string, Set<string>>();

  /** Per trigger ("pipeline:trigger"): what its last check found and left at the source for want of space. In memory only: the next check finds it again. */
  private readonly leftItems = new Map<string, { ref: string; title: string; url?: string }[]>();

  constructor(private readonly e: Engine) {}

  /** What a pipeline's triggers found at their last checks but haven't taken in, because it works on its Most items at once. */
  leftAt(p: PipelineConfig): { ref: string; title: string; url?: string }[] {
    return p.triggers.flatMap((t) => this.leftItems.get(`${p.id}:${t.id}`) ?? []);
  }

  // ───────────────────────── triggers ─────────────────────────

  /**
   * Starts the checks of a pipeline's triggers that are due (or all of them, with `force`, or one with
   * `only`). With `early` (the share keys of calls other checks started this tick, by connection), it
   * starts instead the triggers that aren't due yet but will be within half their interval (at most
   * ALIGN_MS) and would make one of those calls, so the call is made once. `record` collects the
   * share keys of the connector checks started.
   */
  pollDue(p: PipelineConfig, now: number, force: boolean, woken?: Set<string>, only?: string, early?: Map<string, Set<string>>, record?: Map<string, Set<string>>): Promise<unknown>[] {
    const started: Promise<unknown>[] = [];
    for (const t of p.triggers) {
      if (only !== undefined && t.id !== only) continue;
      const key = `${p.id}:${t.id}`;
      if (early) {
        if (t.kind !== "connector" || !t.connector || this.polling.has(key)) continue;
        const st = this.e.runs.triggerState(p.id, t.id);
        if (!isDueSoon(t, st.last_poll, now) || this.earlyAt.get(key) === st.last_poll) continue;
        const k = this.e.gateway.shareKey(t.connector, p.id, t.query);
        if (!k || !early.get(t.connector)?.has(k) || this.heldByLimit(p, t)) continue;
        this.earlyAt.set(key, now);
        started.push(this.startCheck(p, t, st.cursor, now, key));
        continue;
      }
      const wake = t.kind === "connector" && !!t.connector && (woken?.has(t.connector) ?? false);
      if (this.polling.has(key)) {
        if (wake) this.e.woken.add(t.connector!);
        continue;
      }
      const st = this.e.runs.triggerState(p.id, t.id);
      // The PC's clock was set back: a check from "the future" would keep it from running until then.
      if (st.last_poll !== null && st.last_poll > now + 60_000) {
        this.e.runs.setTriggerState(p.id, t.id, st.cursor, now);
        st.last_poll = now;
      }
      // It left work at the source for want of space: look again before its interval is up, but not every tick.
      const again = this.leftBehind[key] !== undefined && st.last_poll !== null && now >= st.last_poll + LEFT_AGAIN_MS;
      if (!force && t.kind === "ai" && now < (this.aiHeldUntil.get(key) ?? 0)) continue;
      if (!force && now < (this.scheduleRetry.get(key)?.at ?? 0)) continue;
      if (!force && !wake && !again && !isDue(t, st.last_poll, now)) {
        if (st.last_poll === null && scheduled(t) && !t.everySec) this.e.runs.setTriggerState(p.id, t.id, null, now);
        continue;
      }
      // Its last check stays as it was, so it's due the moment there's space.
      if (!force && this.heldByLimit(p, t)) {
        if (wake) this.setLeft(key, this.leftBehind[key] ?? now);
        continue;
      }
      if (record && !force && t.kind === "connector" && t.connector) {
        const k = this.e.gateway.shareKey(t.connector, p.id, t.query);
        if (k) (record.get(t.connector) ?? record.set(t.connector, new Set()).get(t.connector)!).add(k);
      }
      started.push(this.startCheck(p, t, st.cursor, now, key));
    }
    return started;
  }

  /** Starts one trigger's check, and tells the app it's checking. */
  private startCheck(p: PipelineConfig, t: Trigger, cursor: string | null, now: number, key: string): Promise<unknown> {
    this.polling.add(key);
    this.e.publish("trigger.checked", { pipeline: p.id, trigger: t.id, checking: true });
    return this.e.track(
      (t.kind === "ai" ? this.fireAi(p, t, now) : t.kind === "schedule" ? this.fireSchedule(p, t, now) : this.pollConnector(p, t, cursor, now))
        .then((problem) => {
          this.scheduleRetry.delete(key);
          const k = `trigger:${key}`;
          if (!problem || !this.nowOf(p, t)) return void this.e.attention.delete(k);
          const text = `${p.name}: ${t.name ?? t.id}: ${problem}`;
          if (this.e.attention.get(k)?.text !== text) this.e.log(`trigger ${key}: ${problem}`);
          this.e.attention.set(k, { at: this.e.clock(), text });
        })
        .catch((e) => {
          // Removed while it was checking: its warning would never go, as only its own next check clears it.
          if (!this.nowOf(p, t)) return;
          if (e instanceof ProviderBlocked) {
            // Postponed, not failed: its last check stays as it was, so it fires once when this lifts.
            this.e.attention.set(`trigger:${key}`, { at: this.e.clock(), text: `${p.name}: ${t.name ?? t.id}: Waiting: ${e.message}` });
            this.e.log(`trigger ${key}: waiting: ${e.message}`);
            return;
          }
          this.e.attention.set(`trigger:${key}`, { at: this.e.clock(), text: `${p.name}: ${t.name ?? t.id}: ${(e as Error).message}` });
          // A schedule whose service can't be reached hasn't had its run yet: it is tried again until it can, sooner than its next slot.
          if (scheduled(t) && (outageOf(e) || marksOf(e).unavailable)) {
            const tries = (this.scheduleRetry.get(key)?.tries ?? 0) + 1;
            this.scheduleRetry.set(key, { tries, at: now + Math.min(60_000 * 2 ** (tries - 1), SCHEDULE_RETRY_MAX_MS) });
          } else this.e.runs.setTriggerState(p.id, t.id, cursor, now);
          this.e.log(`trigger ${key}: ${(e as Error).message}`);
        })
        .finally(() => (this.polling.delete(key), this.e.publish("trigger.checked", { pipeline: p.id, trigger: t.id }))),
    );
  }

  /** A pipeline was saved or deleted: what its removed triggers left on Needs attention goes, as they have no next check to clear it. */
  dropRemoved(pipelineId: string) {
    const prefix = `trigger:${pipelineId}:`;
    const left = [...this.e.attention.keys()].filter((k) => k.startsWith(prefix));
    if (!left.length) return;
    const ids = new Set(this.e.store.getConfig("pipeline", pipelineId)?.triggers.map((t) => t.id));
    for (const k of left) {
      const id = k.slice(prefix.length).split(":")[0]!;
      if (ids.has(id)) continue;
      this.e.attention.delete(k);
      this.reportedSkips.delete(`${pipelineId}:${id}`);
    }
  }

  /** Checks a pipeline's triggers now, whatever their intervals. */
  async checkNow(pipelineId: string) {
    const p = this.e.mustPipeline(pipelineId);
    const hold = this.e.holdOf(p);
    if (hold) throw new Error(this.e.holdMessage(hold));
    await Promise.allSettled(this.pollDue(p, this.e.clock(), true));
  }

  /**
   * Checks one trigger now and starts its countdown again from this moment. Only while the pipeline
   * runs and isn't paused. A trigger that is already checking isn't checked twice (`started: false`).
   */
  async checkTrigger(pipelineId: string, triggerId: string): Promise<{ started: boolean; error: string | null }> {
    const p = this.e.mustPipeline(pipelineId);
    if (!p.triggers.some((t) => t.id === triggerId)) throw new Error(`No trigger "${triggerId}" in pipeline "${p.id}"`);
    if (!p.running) throw new Error("The pipeline is stopped. Start it first.");
    const hold = this.e.holdOf(p);
    if (hold) throw new Error(this.e.holdMessage(hold));
    if (this.heldByLimit(p, p.triggers.find((t) => t.id === triggerId)!)) throw new Error(`${p.name} is working on its Most items at once (${p.maxItems}). The trigger is checked when there's space.`);
    const started = this.pollDue(p, this.e.clock(), true, undefined, triggerId);
    if (!started.length) return { started: false, error: null };
    await Promise.allSettled(started);
    return { started: true, error: this.e.attention.get(`trigger:${p.id}:${triggerId}`)?.text ?? null };
  }

  /**
   * Whether a polling trigger isn't checked for now, because its pipeline has all the work its "Most
   * items at once" allows (under way or waiting a place). Not a connection that hears things only
   * once (Slack's live updates), and not a schedule that only makes an item. A connection not used yet is checked once
   * regardless: that is what connects it, and tells which kind it is.
   */
  private heldByLimit(p: PipelineConfig, t: Trigger): boolean {
    if (!p.maxItems) return false;
    if (t.kind === "ai" ? false : t.kind === "schedule" ? !t.tool : !t.connector || !this.e.gateway.isMade(t.connector, p.id) || this.e.gateway.onePassIntake(t.connector, p.id)) return false;
    return !this.hasSpace(p);
  }

  /** Whether the pipeline can take in another item and start it (its Most items at once). */
  private hasSpace(p: PipelineConfig): boolean {
    return !p.maxItems || this.e.store.itemsInProgress(p.id) + this.e.store.itemsWaiting(p.id) < p.maxItems;
  }

  /**
   * Triggers ("pipeline:trigger") that left work at the source for want of space, and when the
   * first check that did was: a schedule's later ones skip what it has taken since.
   */
  private get leftBehind(): Record<string, number> {
    return this.e.store.setting<Record<string, number>>("leftBehind", {});
  }
  private setLeft(key: string, since: number | null) {
    const { [key]: was, ...rest } = this.leftBehind;
    if (since === null ? was === undefined : was === since) return;
    this.e.store.setSetting("leftBehind", since === null ? rest : { ...rest, [key]: since });
  }

  /**
   * For the canvas: each trigger's last and next check, whether it's checking now, and whether its
   * connection hears about new work live (then the app shows no interval or countdown for it).
   */
  triggerTimes(p: PipelineConfig) {
    const now = this.e.clock();
    const out: Record<string, { last: number | null; next: number | null; checking: boolean; live: boolean; held: boolean; connector?: string; skipped?: { count: number; sample: { ref: string; author: string }[] } }> = {};
    for (const t of p.triggers) {
      const last = this.e.runs.triggerState(p.id, t.id).last_poll;
      const live = t.kind === "connector" && !!t.connector && this.e.gateway.liveIntake(t.connector, p.id);
      const sk = this.skipped.get(`${p.id}:${t.id}`);
      const held = t.kind === "ai" ? this.aiHeldUntil.get(`${p.id}:${t.id}`) : undefined;
      const next = held !== undefined && held > now ? held : nextCheck(t, last, now);
      out[t.id] = { last, next, checking: this.polling.has(`${p.id}:${t.id}`), live, held: this.heldByLimit(p, t), ...(t.connector ? { connector: t.connector } : {}), ...(sk ? { skipped: { count: sk.count, sample: sk.sample.map(({ ref, author }) => ({ ref, author })) } } : {}) };
    }
    return out;
  }

  /** Whether a pipeline's triggers are held by a global, project or pipeline pause. */
  isOnHold(p: { id: string; project?: string }) {
    return this.e.onHold(p);
  }

  /** Counts a trigger check or blocker lookup for API usage. A recording failure never fails the check. */
  private countApiSafe(c: Parameters<Runs["countApi"]>[0]) {
    try {
      this.e.runs.countApi(c);
      if (c.ok) this.e.runs.noteWorked(c.connector);
    } catch (e) {
      this.e.log(`counting an API call: ${(e as Error).message}`);
    }
  }

  logToolSafe(c: Parameters<Runs["logTool"]>[0]) {
    try {
      this.e.runs.logTool({ ...c, input: scrub(c.input) });
    } catch (e) {
      this.e.log(`logging a tool call: ${(e as Error).message}`);
    }
  }

  /**
   * A trigger's pipeline as it is after a check that took a while: `changed` when the trigger now reads
   * something else, `stopped` when the pipeline was stopped meanwhile. Undefined when either is gone.
   */
  private nowOf(p: PipelineConfig, t: Trigger): { p: PipelineConfig; t: Trigger; changed: boolean; stopped: boolean } | undefined {
    const cur = this.e.store.getConfig("pipeline", p.id);
    const ct = cur?.triggers.find((x) => x.id === t.id);
    if (!cur || !ct) return undefined;
    const reads = (x: Trigger) => JSON.stringify([x.kind, x.connector, x.query, x.tool, x.input, x.items, x.prompt]);
    return { p: cur, t: ct, changed: reads(ct) !== reads(t), stopped: !!p.running && !cur.running };
  }

  /** Checks a connection's source and takes in what it found. Gives back what the check couldn't read, if only part of it failed. */
  private async pollConnector(p: PipelineConfig, t: Trigger, cursor: string | null, now: number): Promise<string | void> {
    const impl = await this.e.gateway.instance(t.connector!, p.id);
    if (!impl.intake) throw new Error(`connection "${t.connector}" has no intake`);
    const once = () => this.e.gateway.onePassIntake(t.connector!, p.id);
    const before = once();
    const polled = Date.now();
    let polledOk = false;
    let r: Awaited<ReturnType<typeof impl.intake.poll>>;
    try {
      r = await impl.intake.poll(t.query, cursor);
      polledOk = true;
    } finally {
      this.countApiSafe({ kind: "poll", connector: t.connector!, pipeline: p.id, trigger: t.id, ok: polledOk, ms: Date.now() - polled });
    }
    const all = before || once();
    // The pipeline as it is now, not when the check started: it may have been edited, stopped or deleted meanwhile.
    const now_ = this.nowOf(p, t);
    // What this check asked for isn't what the trigger asks for any more: the next check does. (Messages given only once are kept.)
    if (!now_ || (now_.changed && !all)) return;
    if (now_.stopped && !all) return;
    const limit = now_.p;
    p = now_.p;
    if (!now_.changed) t = now_.t;
    const whole = this.sameScope(p, t);
    let left = false;
    const key = `${p.id}:${t.id}`;
    this.skipped.delete(key);
    await this.recheckBlocked(p, t, impl, r.items, now);
    // Paused while this check was under way: take nothing new (a one-pass connector can't give items twice).
    const held = !all && this.e.onHold(limit);
    const waiting: { ref: string; title: string; url?: string }[] = [];
    for (const item of r.items)
      if (this.take(p, t, item, all || (!held && this.hasSpace(limit))) === "left") {
        left = true;
        waiting.push({ ref: item.ref, title: item.title, ...(item.url ? { url: item.url } : {}) });
      }
    if (left) this.leftItems.set(key, waiting);
    else this.leftItems.delete(key);
    if (r.public !== undefined) this.e.runs.setTriggerPublic(p.id, t.id, r.public);
    this.noteSkipped(p, t, key);
    this.setLeft(key, left ? (this.leftBehind[key] ?? now) : null);
    if (whole && r.complete === true) this.e.store.noteMissing(p.id, t.connector!, t.id, new Set(r.items.map((i) => i.ref)));
    // With some left, the next check starts where this one did, so it finds them again if they still match.
    this.e.runs.setTriggerState(p.id, t.id, left ? cursor : r.cursor, now);
    return r.problem;
  }

  /**
   * Items this trigger took and marked blocked (Mark blocked) that the poll returned: their blockers
   * are read again, at most every BLOCKED_RECHECK_MS (or the trigger's interval) and BLOCKED_PER_POLL
   * a poll. A lookup that fails counts as still blocked. Never throws. When every blocker is closed
   * the marker becomes "[]" and `take` runs the item again.
   */
  private async recheckBlocked(p: PipelineConfig, t: Trigger, impl: ConnectorImpl, items: IntakeItem[], now: number) {
    if (!impl.blockers) return;
    const every = Math.max(t.intervalSec * 1000, BLOCKED_RECHECK_MS);
    const due = this.e.store
      .blockedAmong(p.id, t.connector!, t.id, items.map((i) => i.ref))
      .filter((r) => r.blocked_by !== "[]" && r.stage && FINAL.has(r.stage) && r.stage !== "cancelled" && (r.blocked_checked ?? 0) <= now - every)
      .sort((a, b) => (a.blocked_checked ?? 0) - (b.blocked_checked ?? 0))
      .slice(0, BLOCKED_PER_POLL);
    for (const r of due) {
      try {
        const looked = Date.now();
        let lookedOk = false;
        let res: Awaited<ReturnType<NonNullable<typeof impl.blockers>>>;
        try {
          res = await impl.blockers(r.ref);
          lookedOk = true;
        } finally {
          this.countApiSafe({ kind: "blockers", connector: t.connector!, pipeline: p.id, trigger: t.id, ok: lookedOk, ms: Date.now() - looked });
        }
        const open = res.by.filter((b) => b.state !== "closed").map((b) => b.ref);
        if (open.length) this.e.store.setBlockedChecked(r.work_id, open, now);
        else this.e.store.noteUnblocked(r.work_id, now);
      } catch (e) {
        this.e.log(`reading what blocks ${r.ref}: ${(e as Error).message}`);
        try {
          this.e.store.setBlockedChecked(r.work_id, JSON.parse(r.blocked_by) as string[], now);
        } catch {
          /* nothing more to do */
        }
      }
    }
  }

  /**
   * Re-entry, for connections whose checks return every match (`wholeResults`): after a check that
   * says it is complete, the items this trigger took that it didn't return are missing once more,
   * and leave the search after LEFT_AFTER checks in a row. A check that may have been cut off marks
   * nothing. When the search (or the project's repos for the connection) changed, nothing counts as
   * missing or gone under the old one, before this check's items are taken. False when this check
   * mustn't mark anything as missing.
   */
  private sameScope(p: PipelineConfig, t: Trigger): boolean {
    const connector = t.connector!;
    const type = this.e.d.registry.connectors.get(this.e.store.getConfig("connector", connector)?.type ?? "");
    if (!type?.wholeResults) return false;
    const scope = createHash("sha256")
      .update(JSON.stringify([connector, scopeQuery(t.query),connectorUse(this.e.projectOf(p.id), connector)?.repos.map((r) => r.repo).sort() ?? null]))
      .digest("hex")
      .slice(0, 16);
    if (this.e.runs.triggerScope(p.id, t.id) === scope) return true;
    this.e.store.tx(() => {
      this.e.store.forgetLeft(p.id, t.id);
      this.e.runs.setTriggerScope(p.id, t.id, scope);
    });
    return false;
  }

  private countSkip(p: PipelineConfig, t: Trigger, item: IntakeItem) {
    const key = `${p.id}:${t.id}`;
    const s = this.skipped.get(key) ?? { count: 0, refs: [], sample: [] };
    s.count++;
    s.refs.push(item.ref);
    if (s.sample.length < 5) s.sample.push({ ref: item.ref, author: item.trust?.author ?? "", repo: (item.data as { repo?: string } | undefined)?.repo ?? "" });
    this.skipped.set(key, s);
  }

  /**
   * After a check: Needs attention says items were skipped. It is raised when a check skips something
   * it hasn't reported before, and gone from the next check that skips nothing new (there is no
   * other way to dismiss it, and a public repo with one stranger's open issue would show it forever).
   * The canvas badge keeps the count of the last check.
   */
  private noteSkipped(p: PipelineConfig, t: Trigger, key: string) {
    const k = `trigger:${key}:untrusted`;
    const s = this.skipped.get(key);
    if (!s) {
      this.reportedSkips.delete(key);
      return void this.e.attention.delete(k);
    }
    const seen = this.reportedSkips.get(key) ?? new Set<string>();
    const fresh = s.refs.filter((r) => !seen.has(r));
    this.reportedSkips.set(key, new Set(s.refs));
    if (!fresh.length) return void this.e.attention.delete(k);
    const repos = [...new Set(s.sample.map((x) => x.repo).filter(Boolean))].join(", ") || "the repo";
    const text = `${p.name}: ${t.name ?? t.id}: ${s.count} ${s.count === 1 ? "item" : "items"} skipped because their authors can't write to ${repos}. Change "From people who can't write to the repo" to take them or ask about them.`;
    this.e.attention.set(k, { at: this.e.clock(), text });
  }

  /** Whether an item of this pipeline's project made `ref`, was cancelled in the last {@link UNDONE_GRACE_MS}, and undid it. */
  private undoneHere(p: PipelineConfig, ref: string): boolean {
    const project = this.e.projectOf(p.id)?.id;
    if (!project) return false;
    for (const m of this.e.runs.madeFor(ref)) {
      const w = this.e.store.work(m.workId);
      if (!w || w.stage !== "cancelled" || this.e.clock() - w.stage_since > UNDONE_GRACE_MS || this.e.projectOf(w.pipeline)?.id !== project) continue;
      if (this.e.store.view(w).links.some((l) => l.made && l.undone && l.ref === ref)) return true;
    }
    return false;
  }

  /** Takes in what a check found, if it's new. Without `space`, new work is "left" at the source for a later check. */
  private take(p: PipelineConfig, t: Trigger, item: IntakeItem, space: boolean): "left" | void {
    const connector = t.connector!;
    const seenKey = `${p.id}`;
    // What this pipeline made itself (its own reply, its own issue) doesn't come back in as new work,
    // until another pipeline has taken it in: an issue it split off, sent back through triage, is work again.
    const made = this.e.runs.madeHere(p.id, connector, item.ref);
    const handedOn = made && this.e.store.takenElsewhere(p.id, connector, item.ref);
    if (made && !handedOn) return this.e.store.markSeen(seenKey, connector, item.ref, item.version ?? null, 0);
    let seen = this.e.store.seen(seenKey, connector, item.ref);
    // The echo guard's own mark (no item, no trigger) no longer holds once it was handed on.
    if (handedOn && seen && !seen.work_id && !seen.trigger) seen = undefined;
    // Cancelled with "never run it again here": this pipeline leaves it alone, whatever it does at the source.
    if (seen?.work_id && this.e.undo.keptOut(seen.work_id)) return void (seen.left_at != null && this.e.store.markBack(p.id, connector, item.ref));
    // Text edited on the source after it was taken: the item keeps the text it took (there is no version to say it changed).
    if (seen?.work_id && item.trust) this.noteEdit(seen.work_id, item);
    // Marked blocked by Mark blocked: still blocked, it stays as it is; blockers closed, it runs again.
    if (seen?.blocked_by != null && seen.trigger === t.id) {
      const prev = seen.work_id ? this.e.store.work(seen.work_id) : undefined;
      if (!prev || (FINAL.has(prev.stage) && prev.stage !== "cancelled")) {
        const open = JSON.parse(seen.blocked_by) as string[];
        if (!open.length) return this.rerun(p, t, item, prev, space, "Its blockers are closed");
        if (seen.left_at != null) return this.e.store.markBack(p.id, connector, item.ref);
      }
    }
    // Only the trigger that took it notices it left; another trigger that finds it treats it as seen.
    if (seen?.left_at != null && seen.trigger === t.id) return this.cameBack(p, t, item, seen.work_id ?? 0, space);
    // Answered at the source (the bot already replied in the thread): never new work. Nothing is
    // marked seen, so a later request in it is still new.
    if (item.answered && !seen) return;
    if (seen) {
      if (!item.version || seen.version === item.version) return;
      const type = this.e.d.registry.connectors.get(this.e.store.getConfig("connector", connector)?.type ?? "");
      const rule = t.changedItems ?? type?.changedItems ?? "ignore";
      if (item.answered && rule === "new") return;
      if (rule === "ignore" || (rule === "append" && !seen.work_id)) return this.e.store.markSeen(seenKey, connector, item.ref, item.version, seen.work_id ?? 0);
      if (rule === "append") {
        this.e.store.tx(() => {
          this.e.store.event(seen.work_id!, "origin", `Changed in ${connector}: ${item.title}`, { body: item.body, data: item.data });
          this.e.store.markSeen(seenKey, connector, item.ref, item.version!, seen.work_id!);
        });
        return;
      }
    }
    // Made by an item of this project that was cancelled in the last few minutes and undid it (closed
    // the issue it opened): a check that found it just before it was closed doesn't start new work on
    // it. Not marked seen, so one reopened later on purpose is taken as usual.
    if (!seen && this.undoneHere(p, item.ref)) return;
    const gate = this.gate(p, t, item);
    // Skipped: not marked seen either, so it's taken later if a person who can write labels it.
    if (gate.mode === "skip") return this.countSkip(p, t, item);
    if (!space) return "left";
    const fields: Record<string, unknown> = {};
    for (const [f, path_] of Object.entries(t.save)) fields[f] = pick(item, path_);
    this.e.store.tx(() => {
      const id = this.newItem(p, t, { connector, ref: item.ref, url: item.url, title: item.title, body: item.body, data: gate.data(item.data), fields, trust: gate.trust, approvedAt: gate.approvedAt, hold: gate.mode === "ask" });
      this.e.store.markSeen(seenKey, connector, item.ref, item.version ?? null, id, t.id);
      if (gate.mode === "ask") this.askToTake(id, t.id, gate.reason!);
    });
  }

  // ───────────────────────── who wrote it ─────────────────────────

  /** Whether a write made at `at` for an item was made while its text was nobody's OK (an untrusted stranger's, not yet approved). */
  private taintedAt(r: { trust: WorkRow["trust"]; approvedAt: number | null }, at: number): boolean {
    return r.trust === "untrusted" || (r.trust === "approved" && r.approvedAt !== null && at < r.approvedAt);
  }

  /**
   * Whether something Night Shift itself posted was made for an item nobody had OK'd at the time, so it
   * may carry a stranger's text. `unknown` is the answer when Night Shift has no record of making it:
   * with a sign-in that acts as the owner that is the owner's own doing, otherwise it can't be told.
   */
  private ownTaint(what: { ref: string; commentId?: number; title?: string }, unknown: boolean): boolean {
    const tainted = (c: OwnWrite) => c.workId !== null && this.taintedAt(c, c.at);
    const calls = what.commentId !== undefined ? this.e.own.comments(what.ref, what.commentId) : this.e.own.texts(what.ref, what.title);
    if (calls.length) return calls.some(tainted);
    if (what.commentId !== undefined) {
      // One of ours whose number never came back: it may be this one.
      if (this.e.own.comments(what.ref, what.commentId, false).some(tainted)) return true;
    } else {
      const made = this.e.runs.madeFor(what.ref);
      if (made.length) return made.some((m) => m.trust === "untrusted");
    }
    return unknown;
  }

  /** What a tool call for an item needs to know about it: how its text was trusted when it was taken in (see CallOrigin). */
  originOf(workId: number): CallOrigin | undefined {
    const w = this.e.store.work(workId);
    if (!w) return undefined;
    // Items taken in before this check existed count as approved from when they were taken in: later text by strangers is still held back.
    const legacy = w.trust === null;
    return {
      ref: w.origin_ref,
      title: w.title,
      body: w.description,
      trust: legacy ? "approved" : w.trust,
      approvedAt: legacy ? w.created_at : w.approved_at,
      takenAt: w.created_at,
      tainted: ({ ref, commentId, actsAsOwner }) => this.ownTaint({ ref, commentId }, !actsAsOwner),
    };
  }

  /**
   * Decides whether an intake item's text is trusted (see IntakeTrust) and what the trigger does about it.
   * `trust` is what the item is stored with; `mode` is what to do: take it, skip it or take it held for your OK.
   * Items from connections with no trust gate are never held back.
   */
  gate(p: PipelineConfig, t: Trigger, item: IntakeItem): { mode: "take" | "skip" | "ask"; trust: WorkRow["trust"]; approvedAt: number | null; reason?: string; data: (d: unknown) => unknown } {
    const tr = item.trust;
    if (!tr) return { mode: "take", trust: null, approvedAt: null, data: (d) => d };
    const mark = (trusted: boolean) => (d: unknown) => (d && typeof d === "object" && !Array.isArray(d) ? { ...(d as Record<string, unknown>), trusted } : d);
    const ok = (trust: "trusted" | "labelled", approvedAt: number | null = null) => ({ mode: "take" as const, trust, approvedAt, data: mark(true) });
    // 1. its author can write to the repo (and isn't Night Shift's own sign-in), and Night Shift hasn't put text nobody had OK'd in it
    const ours = this.ownTaint({ ref: item.ref, title: tr.self ? item.title : undefined }, false);
    if (tr.authorTrusted && !tr.self && !ours) return ok("trusted");
    // 2. Night Shift's own sign-in: trusted unless Night Shift made it from text nobody had OK'd
    if (tr.self && !ours) return ok("trusted");
    // 3. a person who can write labelled it, and it hasn't been edited since
    if (tr.requiredLabels > 0) {
      let latest = 0;
      let every = true;
      for (let g = 0; g < tr.requiredLabels && every; g++) {
        const passing = tr.labels.filter((l) => l.group === g && ((l.trusted && !l.self) || (l.self && this.selfLabelPasses(item, l, tr.actsAsOwner))));
        if (!passing.length) every = false;
        for (const l of passing) latest = Math.max(latest, Date.parse(l.at));
      }
      // An edit after the labels takes their word back.
      const edited = tr.editedAt !== null && Date.parse(tr.editedAt) > latest;
      if (every && !edited) return ok("labelled", latest);
    }
    const mode = t.untrusted ?? (tr.public ? "skip" : "take");
    const repo = (item.data as { repo?: string } | undefined)?.repo ?? "the repo";
    const reason = ours && !tr.self ? `Night Shift changed its text on ${repo}, from text nobody had said OK to.` : tr.self ? `Night Shift's own account opened this from text nobody had said OK to, on ${repo}.` : `Opened by ${tr.author}, who can't write to ${repo}.`;
    return { mode, trust: "untrusted", approvedAt: null, reason, data: mark(false) };
  }

  /** A label Night Shift's own sign-in added: it passes when Night Shift added it for an item somebody trusted, or when nobody but the owner could have (a sign-in that acts as the owner). */
  private selfLabelPasses(item: IntakeItem, l: { label: string }, actsAsOwner: boolean): boolean {
    // The latest call of ours that added this label to this ref. Only Night Shift's own clock is compared (GitHub's and this PC's can differ).
    const last = this.e.own.labels(item.ref, l.label, item.title).at(-1);
    if (!last) return actsAsOwner;
    return last.workId === null || !this.taintedAt(last, last.at);
  }

  /** The held item waits for your OK: Needs you asks whether to take it in. */
  askToTake(id: number, triggerId: string, reason: string) {
    const b = this.e.runs.branches(id)[0];
    if (!b) return;
    const nid = this.e.store.addNeeds(id, "trust" as Stage, `trust:${triggerId}`, `${reason} Take it in?`, ["Take it", "Skip"], []);
    this.e.store.move(id, "needs_you", {}, `${reason} Waiting for your go-ahead.`);
    this.e.publish("needs.changed", { id: nid, workId: id });
  }

  /** Whether an item is held at intake, waiting for you to say Take it. */
  heldForTrust(workId: number): boolean {
    return this.e.store.listNeeds({ open: true, workId }).some((n) => n.worker.startsWith("trust:"));
  }

  /** A person's OK: an item whose text was an untrusted stranger's is vouched for from now on. */
  approveText(w: WorkRow, at = this.e.clock()) {
    if (w.trust !== "untrusted") return;
    // An OK given on the source counts from when it was said, not from when it was read.
    this.e.runs.setTrust(w.id, "approved", Math.min(at, this.e.clock()));
    try {
      const d = w.origin_data ? (JSON.parse(w.origin_data) as Record<string, unknown>) : null;
      if (d && typeof d === "object") this.e.store.update(w.id, { origin_data: JSON.stringify({ ...d, trusted: true }) });
    } catch {
      // the data stays as it was
    }
  }

  /** An open item's source text changed on GitHub: say so once, and keep the text it took. */
  private noteEdit(workId: number, item: IntakeItem) {
    const w = this.e.store.work(workId);
    if (!w || FINAL.has(w.stage) || !w.trust || w.trust === "trusted" || !item.trust) return;
    const mine = createHash("sha256").update(`${w.title}\n${w.description}`).digest("hex").slice(0, 16);
    const s = this.e.state(workId, "$trust");
    if (item.trust.textHash === mine || item.trust.textHash === s.get<string>("hash")) return;
    s.set("hash", item.trust.textHash);
    this.e.store.event(workId, "note", `Edited on GitHub${item.trust.editedBy ? ` by ${item.trust.editedBy}` : ""} after it was taken; Night Shift keeps using the text it took.`);
  }

  /**
   * An item this trigger took left its search and is back. While the item it made is still open,
   * that item is told and nothing new starts. Otherwise, with `whenBack: new` (the default on
   * connections that return every match), it runs again as a new item made from the source as it is
   * now; the two items' timelines name each other.
   */
  private cameBack(p: PipelineConfig, t: Trigger, item: IntakeItem, prevId: number, space: boolean): "left" | void {
    const connector = t.connector!;
    const prev = prevId ? this.e.store.work(prevId) : undefined;
    if (prev && !FINAL.has(prev.stage)) {
      this.e.store.tx(() => {
        this.e.store.event(prev.id, "origin", `Back in the trigger's search in ${connector} while this item is still open; not started again: ${item.title}`, { body: item.body, data: item.data });
        this.e.store.markBack(p.id, connector, item.ref);
      });
      return;
    }
    const type = this.e.d.registry.connectors.get(this.e.store.getConfig("connector", connector)?.type ?? "");
    const rule = t.whenBack ?? (type?.wholeResults ? "new" : "ignore");
    if (rule === "ignore" || item.answered) return this.e.store.markBack(p.id, connector, item.ref);
    return this.rerun(p, t, item, prev, space, "It left the trigger's search and came back");
  }

  /**
   * Runs an item again as a new item made from the source as it is now, so its author's trust is asked
   * again. `why` starts the notes on both timelines.
   */
  private rerun(p: PipelineConfig, t: Trigger, item: IntakeItem, prev: WorkRow | undefined, space: boolean, why: string): "left" | void {
    const connector = t.connector!;
    if (item.answered) return this.e.store.markBack(p.id, connector, item.ref);
    const gate = this.gate(p, t, item);
    if (gate.mode === "skip") return this.countSkip(p, t, item);
    if (!space) return "left";
    const fields: Record<string, unknown> = {};
    for (const [f, path_] of Object.entries(t.save)) fields[f] = pick(item, path_);
    this.e.store.tx(() => {
      const id = this.newItem(p, t, { connector, ref: item.ref, url: item.url, title: item.title, body: item.body, data: gate.data(item.data), fields, trust: gate.trust, approvedAt: gate.approvedAt, hold: gate.mode === "ask" });
      this.e.store.markSeen(p.id, connector, item.ref, item.version ?? null, id, t.id);
      if (gate.mode === "ask") this.askToTake(id, t.id, gate.reason!);
      if (prev) {
        this.e.store.event(prev.id, "note", `${why}: run again as #${id}.`);
        this.e.store.event(id, "note", `Run again from #${prev.id}: ${why.charAt(0).toLowerCase()}${why.slice(1)}.`);
        this.hidePrevious(p, t, prev.id, id);
      } else this.e.store.event(id, "note", `${why}.`);
    });
  }

  /**
   * With the trigger's `hidePrevious`: an item run again first hides what the previous item posted
   * on the same source item (on GitHub, its comments, minimized as outdated), from the links it
   * recorded; what was undone is skipped. The new item's steps wait until that's done. What can't be
   * hidden is noted on the new item; it never stops the run.
   */
  hidePrevious(p: PipelineConfig, t: Trigger, prevId: number, id: number) {
    if (!t.hidePrevious) return;
    const prev = this.e.store.work(prevId);
    if (!prev) return;
    const links = (JSON.parse(prev.links || "[]") as Link[]).filter((l) => l.created && !l.undone && l.connector === prev.origin_connector && l.ref.startsWith(`${prev.origin_ref}#`));
    if (!links.length) return;
    this.e.hiding.add(id);
    const hide = async () => {
      const impl = await this.e.gateway.instance(prev.origin_connector, p.id);
      if (!impl.hide) return;
      let hidden = 0;
      for (const l of links) {
        const started = Date.now();
        try {
          const ok = await impl.hide({ ref: l.ref, url: l.url, role: l.role });
          this.e.runs.logTool({ workId: id, connector: prev.origin_connector, tool: "hide", access: "write", input: { ref: l.ref }, result: { hidden: ok }, ok: true, ms: Date.now() - started });
          if (ok) hidden++;
        } catch (e) {
          this.e.runs.logTool({ workId: id, connector: prev.origin_connector, tool: "hide", access: "write", input: { ref: l.ref }, ok: false, error: (e as Error).message, ms: Date.now() - started });
          this.e.store.event(id, "error", `Couldn't hide ${l.role ?? "a post"} ${l.ref} from #${prevId}: ${(e as Error).message}`);
        }
      }
      if (hidden) {
        const what = `${hidden} ${hidden === 1 ? "post" : "posts"}`;
        this.e.store.event(id, "note", `Hid ${what} #${prevId} made on ${prev.origin_ref}, as outdated.`);
        this.e.store.event(prevId, "note", `${what} it made on ${prev.origin_ref} hidden as outdated: run again as #${id}.`);
      }
    };
    this.e.track(
      hide()
        .catch((e) => this.e.store.event(id, "error", `Couldn't hide what #${prevId} posted: ${(e as Error).message}`))
        .finally(() => this.e.hiding.delete(id)),
    );
  }

  newItem(p: PipelineConfig, t: Trigger, o: { connector: string; ref: string; url?: string; title: string; body?: string; data?: unknown; fields: Record<string, unknown>; force?: boolean; test?: boolean; hold?: boolean; trust?: WorkRow["trust"]; approvedAt?: number | null }): number {
    const g = normalize(p);
    const version = this.e.runs.versionOf(g);
    const first = targets(flattenSubpipelines(g), t.id).map((step) => ({ step, via: `${t.id}:` }));
    const id = this.e.runs.createItem({ pipeline: p.id, version, trigger: t.id, connector: o.connector, ref: o.ref, url: o.url, title: o.title, body: o.body, data: o.data, fields: o.fields, first: [], trust: o.trust, approvedAt: o.approvedAt, test: o.test });
    if (o.force) this.e.store.update(id, { force: FORCE });
    const pinned = this.e.graphOf(this.e.store.work(id)!)!;
    this.e.startBranches(id, pinned, first.map((f) => f.step), `${t.id}:`);
    if (o.hold) for (const b of this.e.runs.branches(id)) this.e.runs.setBranch(b.id, { status: "paused", released: 0, reason: "Waiting for your go-ahead." });
    if (!first.length) this.e.finish(id, "done", "nothing is wired to its trigger");
    this.e.publish("work.changed", { id, stage: "running", from: null });
    return id;
  }

  /** A schedule fires: one item, or one per result of its read tool (one open item per key). */
  private async fireSchedule(p: PipelineConfig, t: Trigger, now: number) {
    const st = this.e.runs.triggerState(p.id, t.id);
    // Its run is ticked off together with the items it makes, so a quit or an outage in between doesn't lose it.
    const fired = () => this.e.runs.setTriggerState(p.id, t.id, st.cursor, now);
    if (!t.tool) {
      const title = fillTemplate(t.title ?? t.name ?? "Scheduled run", () => "") || "Scheduled run";
      this.e.store.tx(() => (fired(), this.newItem(p, t, { connector: t.connector ?? "", ref: `${t.id}@${now}`, title, fields: {} })));
      return;
    }
    if (!t.connector) throw new Error("A schedule that reads needs a connection");
    const def = await this.e.gateway.tool(t.connector, t.tool, p.id);
    if (def.access !== "read") throw new Error(`${t.tool} writes; a schedule may only read`);
    const result = await this.e.gateway.callAsOwner(t.connector, t.tool, fillValue(t.input ?? {}, () => undefined), undefined, p.id);
    // Paused, stopped or changed while the read was under way: make nothing. It is still due, so it runs once it may.
    const cur = this.nowOf(p, t);
    if (!cur || cur.changed || cur.stopped || this.e.onHold(cur.p)) return;
    p = cur.p;
    t = cur.t;
    const list = pick(result, t.items);
    // Without a key, a later firing couldn't tell what was taken from what was left, so all of it is taken.
    const lkey = `${p.id}:${t.id}`;
    const since = this.leftBehind[lkey];
    const limit = this.e.store.getConfig("pipeline", p.id) ?? p;
    let left = false;
    if (!Array.isArray(list)) throw new Error(`${t.tool}'s result has no list at "${t.items || "(the result)"}"`);
    let keyless = 0;
    this.e.store.tx(() => {
      fired();
      list.forEach((el, i) => {
        const f: Record<string, unknown> = el && typeof el === "object" ? (el as Record<string, unknown>) : { value: el };
        const walk = (ps: string[]) => ps.reduce<unknown>((c, k) => (c == null || typeof c !== "object" ? undefined : (c as Record<string, unknown>)[k]), f);
        if (t.filter && !testRule(t.filter, { get: (ps) => f[ps[0]!], visits: () => 0, now: this.e.clock })) return;
        const key = t.key ? fillTemplate(t.key, walk).trim() : null;
        // Without its key a row couldn't be told from one already taken, and would come in at every firing.
        if (key === "") return void keyless++;
        let hold = false;
        if (key) {
          const prev = this.e.runs.triggerKey(p.id, t.id, key);
          if (prev) {
            const pw = prev.work_id ? this.e.store.work(prev.work_id) : undefined;
            if (pw && !FINAL.has(pw.stage)) return;
            if (since !== undefined && prev.fired_at >= since) return; // taken since the firing this one carries on from
            if (t.repeat.mode === "cooldown" && prev.fired_at + t.repeat.cooldownMin * 60_000 > now) return;
            if (t.repeat.mode === "needs-you") hold = true;
          }
          if (!hold && !this.hasSpace(limit)) {
            left = true;
            return;
          }
        }
        const title = t.title ? fillTemplate(t.title, walk) : String(f.title ?? key ?? `${t.name ?? t.id} ${i + 1}`);
        const fields: Record<string, unknown> = {};
        for (const [k, path_] of Object.entries(t.save)) fields[k] = pick(f, path_);
        this.e.store.tx(() => {
          const id = this.newItem(p, t, { connector: t.connector!, ref: key ?? `${t.id}@${now}#${i}`, url: typeof f.url === "string" ? f.url : undefined, title, body: typeof f.body === "string" ? f.body : undefined, data: el, fields, hold });
          if (key) this.e.runs.setTriggerKey(p.id, t.id, key, id);
          if (hold) {
            const b = this.e.runs.branches(id)[0];
            if (b) {
              const nid = this.e.store.addNeeds(id, "repeat" as Stage, `repeat:${t.id}`, `"${title}" came up again (key ${key}). Run it again?`, ["Run", "Skip"], []);
              this.e.store.move(id, "needs_you", {}, `${key} came up again; waiting for your go-ahead.`);
              this.e.publish("needs.changed", { id: nid, workId: id });
            }
          }
        });
      });
      this.setLeft(lkey, left ? (since ?? now) : null);
    });
    if (keyless) throw new Error(`${keyless} of ${list.length} rows have nothing for the key "${t.key}", so they were left out. Check the field names in Key`);
  }

  /** An AI trigger fires: asks AI its prompt and makes one item per row of the answer. */
  private async fireAi(p: PipelineConfig, t: Trigger, now: number) {
    const key = `${p.id}:${t.id}`;
    const room = p.maxItems ? p.maxItems - this.e.store.itemsInProgress(p.id) - this.e.store.itemsWaiting(p.id) : Infinity;
    if (room <= 0) {
      this.e.log(`AI trigger ${key}: made nothing; ${p.name} has no space under its Most items at once.`);
      return;
    }
    const cap = Math.max(1, Math.min(t.perRun ?? 5, room));
    const st = this.e.runs.triggerState(p.id, t.id);
    this.e.runs.setTriggerState(p.id, t.id, st.cursor, now);
    const d = new Date(now);
    const two = (n: number) => String(n).padStart(2, "0");
    const vars: Record<string, string> = {
      date: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`,
      day: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][d.getDay()]!,
      time: `${two(d.getHours())}:${two(d.getMinutes())}`,
    };
    let prompt = fillTemplate(t.prompt ?? "", (ps) => vars[ps[0]!] ?? "");
    const recent = this.e.store.recentTitles(p.id, t.id, now - 30 * 86_400_000, 30);
    if (recent.length) prompt += `\n\nMade by this trigger recently (avoid making the same thing again unless the prompt asks for it):\n${recent.map((x) => `- ${x}`).join("\n")}`;
    prompt += `\n\nMake at most ${cap} items. Make none if there is nothing worth making.`;
    const system = "You make work items for a Night Shift pipeline from the owner's prompt. Each item you return starts the pipeline once.";
    const schema = z.object({
      items: z
        .array(
          z.object({
            title: z.string().min(1).max(200).describe("The item's title."),
            body: z.string().optional().describe("The item's text, if it needs more than the title."),
            ...writeShape(t.writes),
          }),
        )
        .max(cap),
    });
    let rows: Record<string, unknown>[];
    try {
      const task = t.modelClass ?? "build";
      const r = await this.e.ai.askFull(this.e.routeOfModel(t.model, task, t.modelOnly), { prompt, schema, system }, { pipeline: p.id, worker: t.id, stage: "trigger", task });
      rows = (r.value as { items: Record<string, unknown>[] }).items;
    } catch (e) {
      const block = this.e.heldBy(e as Error);
      if (block) {
        this.e.runs.setTriggerState(p.id, t.id, st.cursor, st.last_poll);
        this.aiHeldUntil.set(key, block.until);
        throw block;
      }
      throw e;
    }
    this.aiHeldUntil.delete(key);
    const limit = this.e.store.getConfig("pipeline", p.id) ?? p;
    const same = this.nowOf(p, t);
    if (same && !same.changed) {
      p = same.p;
      t = same.t;
    }
    if (!same || same.changed || !limit.running || this.e.onHold(limit)) {
      this.e.log(`AI trigger ${t.id}: made nothing; the pipeline was paused while AI was answering.`);
      return;
    }
    rows = rows.slice(0, cap);
    let dropped = 0;
    rows.forEach((r, i) => {
      if (dropped) {
        dropped++;
        return;
      }
      const walk = (ps: string[]) => ps.reduce<unknown>((c, k) => (c == null || typeof c !== "object" ? undefined : (c as Record<string, unknown>)[k]), r);
      const rkey = t.key ? fillTemplate(t.key, walk).trim() || null : null;
      let hold = false;
      if (rkey) {
        const prev = this.e.runs.triggerKey(p.id, t.id, rkey);
        if (prev) {
          const pw = prev.work_id ? this.e.store.work(prev.work_id) : undefined;
          if (pw && !FINAL.has(pw.stage)) return;
          if (t.repeat.mode === "cooldown" && prev.fired_at + t.repeat.cooldownMin * 60_000 > now) return;
          if (t.repeat.mode === "needs-you") hold = true;
        }
      }
      if (!hold && !this.hasSpace(limit)) {
        dropped = 1;
        return;
      }
      const title = (t.title ? fillTemplate(t.title, walk) : String(r.title ?? "")).trim() || `${t.name ?? t.id} ${i + 1}`;
      const fields: Record<string, unknown> = {};
      for (const k of Object.keys(t.writes)) if (k in r) fields[k] = r[k];
      for (const [k, path_] of Object.entries(t.save)) fields[k] = pick(r, path_);
      this.e.store.tx(() => {
        const id = this.newItem(p, t, { connector: "", ref: rkey ?? `${t.id}@${now}#${i}`, title, body: typeof r.body === "string" ? r.body : undefined, data: r, fields, hold });
        if (rkey) this.e.runs.setTriggerKey(p.id, t.id, rkey, id);
        if (hold && this.e.runs.branches(id)[0]) {
          const nid = this.e.store.addNeeds(id, "repeat" as Stage, `repeat:${t.id}`, `"${title}" came up again (key ${rkey}). Run it again?`, ["Run", "Skip"], []);
          this.e.store.move(id, "needs_you", {}, `${rkey} came up again; waiting for your go-ahead.`);
          this.e.publish("needs.changed", { id: nid, workId: id });
        }
      });
    });
    if (dropped) this.e.log(`AI trigger ${t.id}: dropped ${dropped} row${dropped === 1 ? "" : "s"}; no space left under Most items at once.`);
  }

  /** Runs a test item through a pipeline from one of its triggers, even while the pipeline is stopped. */
  testItem(pipelineId: string, triggerId: string | undefined, sample: { title: string; body?: string; url?: string; data?: unknown; fields?: Record<string, unknown> }) {
    const p = this.e.mustPipeline(pipelineId);
    const t = (triggerId ? p.triggers.find((x) => x.id === triggerId) : p.triggers[0]) ?? undefined;
    if (!t) throw new Error(triggerId ? `${p.name} has no trigger "${triggerId}"` : `${p.name} has no trigger`);
    if (!sample.title?.trim()) throw new Error("Give the test item a title");
    return this.e.store.tx(() =>
      this.newItem(p, t, { connector: t.connector ?? "", ref: `test-${randomUUID().slice(0, 8)}`, url: sample.url, title: `[test] ${sample.title.trim()}`, body: sample.body, data: sample.data, fields: sample.fields ?? {}, force: true, test: true }),
    );
  }
}
