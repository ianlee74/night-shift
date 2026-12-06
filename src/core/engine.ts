import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Ctx, IntakeItem, Link, McpServer, ProposedAction, Role, RunRequest, ToolCall, WorkerModule } from "../sdk/index.js";
import { DEFAULT_RUN_TOOLS } from "../providers/claude-code.js";
import { BRIDGE_SERVER, Bridges } from "./bridge.js";
import { AiGateway, ProviderBlocked, type RouteReq } from "./ai.js";
import { fmtUsd } from "./budgets.js";
import { AppNotifyRule, type NotifyRule, type PipelineConfig, type WorkerConfig } from "./config.js";
import { Gateway, secretName, type Secrets } from "./gateway.js";
import type { Registry } from "./modules.js";
import { pruneTranscripts, retentionDays } from "./retention.js";
/** How often open work's external claims are renewed. */
const CLAIM_RENEW_MS = 10 * 60_000;
/** How often a worker's `answerFrom` looks for a reply to its open question. */
const ANSWER_CHECK_MS = 2 * 60_000;
import { FINAL, Store, verifyOf, type Stage, type VerifyState, type WorkRow } from "./store.js";

/**
 * The scheduler. `tick()` is serial and never waits for a step: it polls due intakes and starts
 * steps (each in its own promise, capped per worker and per machine). A step's outcome is applied
 * only if the item still holds the lease the step started with, so a late result after a cancel,
 * retry or restart changes nothing.
 *
 * Stages: intake → triaging → ready → (waiting) → building → (verifying) → delivering →
 * monitoring → done, plus needs_you, failed and cancelled. Verifying waits for the owner's check.
 */

export interface EngineDeps {
  db: DatabaseSync;
  home: string;
  registry: Registry;
  secrets: Secrets;
  clock?: () => number;
  log?: (m: string) => void;
  publish?: (topic: string, data: unknown) => void;
  /** How to start the MCP bridge for an AI run (command plus the pipe in env), if there is one. */
  bridge?: () => McpServer | null;
}

/** How often finished work's old transcripts are pruned. */
const PRUNE_EVERY_MS = 6 * 3_600_000;
/** Largest prompt file read into a worker's config. */
const PROMPT_FILE_MAX = 256 * 1024;
const RESUME_NUDGE =
  "You were interrupted (Night Shift restarted, or this step is being retried after an error). Check the state of your work, continue from where you stopped, and then give your final answer as before.";

const NOTIFY_TEXT: Partial<Record<Stage, string>> = {
  done: "✅ {{pipeline}}: #{{id}} {{title}} is done. {{outcome}} {{url}}",
  failed: "❌ {{pipeline}}: #{{id}} {{title}} failed. {{reason}} {{url}}",
  needs_you: "🙋 {{pipeline}}: #{{id}} {{title}} needs you. {{url}}",
  verifying: "🔍 {{pipeline}}: #{{id}} {{title}} is ready for you to check. {{url}}",
  cancelled: "{{pipeline}}: #{{id}} {{title}} was cancelled.",
};

/** The default text when a monitor sends work back to its builder. */
const REWORK_TEXT = "↩ {{pipeline}}: #{{id}} {{title}} was sent back for changes. {{url}}";

const STEP_STAGE: Record<Role, Stage> = { triage: "triaging", builder: "building", outlet: "delivering", monitor: "monitoring" };
const TASK: Record<Role, string> = { triage: "understand", builder: "build", outlet: "deliver", monitor: "monitor" };

/** The asker on Night Shift's own questions (cost ceilings); not a worker, so answers never reach a module. */
export const BUDGET_ASKER = "night-shift";

export class Engine {
  readonly store: Store;
  readonly gateway: Gateway;
  readonly ai: AiGateway;
  readonly bridges: Bridges;
  readonly machineId: string;
  /** Problems that aren't tied to one item (a failing intake, a missing module). */
  readonly attention = new Map<string, { at: number; text: string }>();
  private readonly clock: () => number;
  private readonly log: (m: string) => void;
  private readonly publish: (topic: string, data: unknown) => void;
  private readonly running = new Map<number, { worker: string; token: string; abort: AbortController; step?: Promise<unknown> }>();
  /** Set while shutting down: steps stopped now keep their leases, so they resume on the next start. */
  private stopping = false;
  /** When external claims were last renewed (see renewClaims). */
  private lastRenew = 0;
  private lastAnswerCheck = 0;
  private lastPrune = 0;
  private checkingAnswers = new Set<number>();
  private readonly inflight = new Set<Promise<unknown>>();
  private readonly polling = new Set<string>();
  private readonly approving = new Set<number>();
  /** Connectors whose intake said it has something new; polled on the next tick. */
  private readonly woken = new Set<string>();
  /** Preview processes started from the verify card, by work id. */
  private readonly previews = new Map<number, ChildProcess>();
  /** Work whose session the owner has open by hand; Night Shift doesn't run it meanwhile. */
  private readonly held = new Set<number>();
  /** Verify chats with a reply coming, by work item. */
  private readonly chatting = new Map<number, AbortController>();

  constructor(private readonly d: EngineDeps) {
    this.clock = d.clock ?? Date.now;
    this.log = d.log ?? (() => {});
    this.publish = d.publish ?? (() => {});
    this.store = new Store(d.db, this.clock);
    this.store.onMove = (id, stage, from) => {
      this.publish("work.changed", { id, stage, from });
      if (stage !== from) this.notify(id, stage, from);
    };
    this.store.onConfig = (kind, id) => this.publish("config.changed", { kind, id });
    this.store.promptKeys = (module) => d.registry.workers.get(module)?.prompts ?? [];
    // Workers saved before prompt history existed get their current prompts as version 1.
    for (const w of this.store.listConfig("worker")) this.store.notePrompts(w);
    this.gateway = new Gateway(d.registry, (id) => this.store.getConfig("connector", id), d.secrets, this.log, (id) => this.woken.add(id), (pipeline, connector) => this.store.getConfig("pipeline", pipeline)?.uses[connector]);
    // Writes that say how to reverse themselves (a folder write keeps the old file) are undone on cancel.
    this.gateway.onUndo = (workId, connector, _tool, hints) => {
      for (const h of hints) this.recordCreated(workId, { connector, ref: `${h.tool} ${JSON.stringify(h.input)}`, title: h.summary, role: "change", created: true, undo: { tool: h.tool, input: h.input, summary: h.summary } });
    };
    this.ai = new AiGateway(d.registry, this.store, d.secrets, this.log, this.clock, d.home);
    this.ai.onSignedOut = (id, text) => this.publish("provider.signed-out", { id, name: this.store.getConfig("provider", id)?.name ?? id, text });
    this.bridges = new Bridges(this.gateway);
    this.machineId = this.store.setting<string | null>("machineId", null) ?? this.newMachineId();
  }

  /**
   * A pipeline's notify rules: when work reaches a chosen stage, send a message through a
   * connector's tool (a webhook to Discord or Teams, a Slack post, an email connector, any MCP
   * tool). Failures are logged on the timeline and never affect the work.
   */
  private notify(id: number, stage: Stage, from?: Stage) {
    const w = this.store.work(id);
    const p = w && this.store.getConfig("pipeline", w.pipeline);
    if (!w || !p) return;
    for (const r of this.noticesFor(p.id, p.notify ?? [], stage, from, this.stepWorker(w, stage, from))) {
      const vars: Record<string, string> = {
        id: String(w.id),
        title: w.title,
        stage,
        outcome: w.outcome ?? "",
        reason: w.reason ?? "",
        url: w.origin_url ?? "",
        pipeline: p.name,
      };
      const fill = (v: unknown): unknown =>
        typeof v === "string" ? v.replace(/\{\{(\w+)\}\}/g, (m, k) => vars[k] ?? m) : Array.isArray(v) ? v.map(fill) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)])) : v;
      // A `send` notice that only chooses where it goes (e.g. a Slack channel) still gets the default message.
      const text = (stage === "building" && from === "monitoring" ? REWORK_TEXT : NOTIFY_TEXT[stage]) ?? "#{{id}} {{title}}: {{stage}}";
      const input = fill(!r.input ? { text } : r.tool === "send" && !r.input.text ? { ...r.input, text } : r.input);
      this.track(
        this.gateway
          .callAsOwner(r.connector, r.tool, input, w.id, w.pipeline)
          .then(() => this.store.event(id, "notify", `Sent a ${stage} notice through ${r.connector}/${r.tool}.`))
          .catch((e) => {
            this.store.event(id, "notify", `Couldn't send the ${stage} notice through ${r.connector}/${r.tool}: ${(e as Error).message}`);
            this.log(`notify ${id}: ${(e as Error).message}`);
          }),
      );
    }
  }

  /**
   * The notices due when work in a pipeline reaches a stage: the pipeline's own rules, then the
   * app-wide ones that cover it. A connector, tool and channel already sent to by the pipeline's
   * rules isn't sent to again by an app-wide one.
   */
  private noticesFor(pipeline: string, own: NotifyRule[], stage: Stage, from?: Stage, worker?: string | null): NotifyRule[] {
    // A rule on one step (`worker`) or after one stage (`from`) is sent only there.
    const hit = (r: NotifyRule) => r.on.includes(stage as NotifyRule["on"][number]) && (!r.worker || r.worker === worker) && (!r.from || (!!from && r.from.includes(from)));
    const out = own.filter(hit);
    const key = (r: NotifyRule) => `${r.connector}/${r.tool}/${typeof r.input?.channel === "string" ? r.input.channel : ""}`;
    const seen = new Set(out.map(key));
    const project = this.store.getConfig("pipeline", pipeline)?.project;
    for (const r of this.notificationRules()) {
      if (!r.enabled || !hit(r) || (r.pipelines.length && !r.pipelines.includes(pipeline)) || (r.projects.length && !(project && r.projects.includes(project)))) continue;
      const k = key(r);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(r);
    }
    return out;
  }

  /**
   * The worker whose step a move belongs to, for notices set on one step: the worker that asked or
   * failed (work that needs you or failed keeps the stage to resume in), else the worker of the
   * stage the work just left (the triage that closed it, the outlet that delivered it).
   */
  private stepWorker(w: WorkRow, stage: Stage, from?: Stage): string | null {
    const parked = (s?: Stage | null) => s === "needs_you" || s === "failed";
    const at = parked(stage) || parked(from) ? w.resume_stage : from;
    switch (at) {
      case "intake":
      case "triaging":
      case "ready":
      case "waiting":
        return w.triage_worker;
      case "building":
      case "verifying":
        return w.builder;
      case "delivering":
        return w.outlet;
      case "monitoring":
        return w.monitor;
      default:
        return null;
    }
  }

  /** App-wide notices (Settings → Notifications). Bad entries are skipped, not fatal. */
  notificationRules(): AppNotifyRule[] {
    const raw = this.store.setting<unknown[]>("notifications", []);
    return (Array.isArray(raw) ? raw : []).flatMap((r) => {
      const ok = AppNotifyRule.safeParse(r);
      return ok.success ? [ok.data] : [];
    });
  }

  setNotificationRules(rules: unknown) {
    const parsed = z.array(AppNotifyRule).parse(rules);
    const ids = new Set<string>();
    for (const r of parsed) {
      if (ids.has(r.id)) throw new Error(`Two notices have the id "${r.id}"`);
      ids.add(r.id);
      if (!this.store.getConfig("connector", r.connector)) throw new Error(`No connector "${r.connector}"`);
    }
    this.store.setSetting("notifications", parsed);
    this.publish("config.changed", { kind: "notifications", id: "app" });
    return parsed;
  }

  /** Sends a test notice through a connector, as the owner. */
  async testNotice(connector: string, tool = "send", channel?: string) {
    const input = { text: "This is a test notice from Night Shift. If you can read it, notices will arrive here.", title: "Test notice" };
    await this.gateway.callAsOwner(connector, tool, channel ? { ...input, channel } : input);
    return { sent: true };
  }

  /** Connectors that can carry notices: those with a `send` write tool. */
  async noticeChannels() {
    const out: { id: string; name: string; type: string }[] = [];
    for (const c of this.store.listConfig("connector")) {
      if (!c.enabled) continue;
      const tools = await this.gateway
        .instance(c.id)
        .then((i) => i.tools())
        .catch(() => []);
      if (tools.some((t) => t.name === "send" && t.access === "write")) out.push({ id: c.id, name: c.name, type: c.type });
    }
    return out;
  }

  private newMachineId() {
    const id = randomUUID();
    this.store.setSetting("machineId", id);
    return id;
  }

  get registry() {
    return this.d.registry;
  }
  get secrets() {
    return this.d.secrets;
  }
  /** The Night Shift data folder. */
  get home() {
    return this.d.home;
  }

  // ───────────────────────── lifecycle ─────────────────────────

  /** Removes transcripts of work that finished longer ago than the retention setting. */
  pruneTranscripts() {
    try {
      const r = pruneTranscripts(this.store, this.d.home, this.clock(), retentionDays(this.store), (id) => this.running.has(id));
      if (r.removed) this.log(`retention: removed the transcripts of ${r.removed} finished item(s), ${Math.round(r.bytes / 1024)} KB`);
      return r;
    } catch (e) {
      this.log(`retention: ${(e as Error).message}`);
      return { removed: 0, bytes: 0 };
    }
  }

  /** Recovers from a crash or restart. Call once before the first tick. */
  recover() {
    // A run killed with the app leaves its MCP config (holding a now-dead bridge token) beside its
    // transcript. Tokens only live in memory, so every one left at startup is stale: remove them.
    const tdir = path.join(this.d.home, "transcripts");
    if (fs.existsSync(tdir)) {
      for (const item of fs.readdirSync(tdir)) {
        const dir = path.join(tdir, item);
        try {
          for (const f of fs.readdirSync(dir)) if (/^mcp-.*\.json$/.test(f)) fs.rmSync(path.join(dir, f), { force: true });
        } catch {}
      }
    }
    for (const l of this.store.leases()) {
      this.store.tx(() => {
        this.store.dropLease(l.work_id);
        this.store.event(l.work_id, "restart", `Night Shift restarted while ${l.worker} was working on this; that step runs again.`);
      });
    }
    // An approved write that was running when we stopped may or may not have happened. Never repeat it.
    const stuck = this.d.db.prepare("SELECT a.*, n.work_id FROM actions a JOIN needs n ON n.id = a.needs_id WHERE a.status = 'executing'").all() as {
      id: number;
      needs_id: number;
      work_id: number;
      connector: string;
      summary: string;
    }[];
    for (const a of stuck) {
      this.store.tx(() => {
        this.store.setAction(a.id, "failed", undefined, "interrupted by a restart");
        this.store.resolveNeeds(a.needs_id, "failed", { approved: true, text: "interrupted" });
        const reason = `An approved action was interrupted by a restart: "${a.summary}". Check ${a.connector} to see whether it happened before retrying.`;
        this.store.move(a.work_id, "failed", { reason, resume_stage: this.store.needs(a.needs_id)!.stage }, reason);
      });
    }
  }

  get paused() {
    return this.store.setting("paused", false);
  }
  setPaused(p: boolean) {
    this.store.setSetting("paused", p);
  }
  /** Projects paused on their own: their pipelines take in and start nothing new. */
  get pausedProjects(): string[] {
    return this.store.setting<string[]>("pausedProjects", []);
  }
  setProjectPaused(project: string, on: boolean) {
    const rest = this.pausedProjects.filter((x) => x !== project);
    this.store.setSetting("pausedProjects", on ? [...rest, project] : rest);
  }
  /** True when nothing new may start for this pipeline: the global pause, or its project's. */
  private onHold(p: { project?: string } | undefined) {
    return this.paused || (!!p?.project && this.pausedProjects.includes(p.project));
  }

  /** Waits for every running step and poll (tests, shutdown). */
  async idle() {
    while (this.inflight.size) await Promise.allSettled([...this.inflight]);
  }

  /** Stops running steps without changing their work; they resume on the next start. */
  async shutdown(waitMs = 15_000) {
    this.stopping = true;
    for (const r of this.running.values()) r.abort.abort();
    for (const c of this.chatting.values()) c.abort();
    await Promise.race([this.idle(), new Promise((r) => setTimeout(r, waitMs).unref?.())]);
  }

  private track<T>(p: Promise<T>): Promise<T> {
    this.inflight.add(p);
    p.finally(() => this.inflight.delete(p)).catch(() => {});
    return p;
  }

  // ───────────────────────── tick ─────────────────────────

  tick() {
    if (this.stopping) return;
    const now = this.clock();
    void this.ai.checkStatus().catch((e) => this.log(`provider status: ${(e as Error).message}`));
    // A budget lowered (or spend recorded elsewhere) stops runs that are now over it.
    try {
      this.ai.checkBudgets();
    } catch (e) {
      this.log(`budget check: ${(e as Error).message}`);
    }
    const woken = new Set(this.woken);
    this.woken.clear();
    if (!this.paused) {
      for (const p of this.store.listConfig("pipeline")) if (p.automation && !this.onHold(p)) this.pollDue(p, now, false, woken);
    }
    if (now - this.lastRenew >= CLAIM_RENEW_MS) {
      this.lastRenew = now;
      this.track(this.renewClaims().catch((e) => this.log(`renewing claims: ${(e as Error).message}`)));
    }
    if (now - this.lastPrune >= PRUNE_EVERY_MS) {
      this.lastPrune = now;
      this.pruneTranscripts();
    }
    if (!this.paused && now - this.lastAnswerCheck >= ANSWER_CHECK_MS) {
      this.lastAnswerCheck = now;
      this.checkAnswers();
    }
    for (const w of this.store.listWork({ active: true })) {
      if (this.running.has(w.id)) continue;
      try {
        this.dispatch(w, now);
      } catch (e) {
        this.log(`dispatch ${w.id}: ${(e as Error).stack}`);
      }
    }
  }

  /**
   * Keeps this machine's external claims alive for as long as the work is open (needs you and
   * waiting included), so they never expire under it. Connectors without `renew` are skipped.
   */
  private async renewClaims() {
    for (const w of this.store.listWork({ active: true })) {
      const p = this.store.getConfig("pipeline", w.pipeline);
      if (!p?.claim) continue;
      const impl = await this.gateway.instance(w.origin_connector, w.pipeline).catch(() => null);
      if (!impl?.renew) continue;
      await impl.renew(w.origin_ref, p.claim.method, this.machineId).catch((e: Error) => this.log(`renewing the claim on ${w.origin_ref}: ${e.message}`));
    }
  }

  /** Asks each worker with `answerFrom` whether a reply elsewhere answers its open question. */
  checkAnswers(): Promise<unknown>[] {
    const out: Promise<unknown>[] = [];
    for (const n of this.store.listNeeds({ open: true })) {
      if (this.checkingAnswers.has(n.id) || this.store.actions(n.id).length) continue;
      const w = this.store.work(n.work_id);
      const worker = this.store.getConfig("worker", n.worker);
      const mod = worker && this.d.registry.workers.get(worker.module);
      if (!w || w.stage !== "needs_you" || !worker?.enabled || !mod?.answerFrom) continue;
      if (this.onHold(this.store.getConfig("pipeline", w.pipeline))) continue;
      this.checkingAnswers.add(n.id);
      const run = (async () => {
        const got = await mod.answerFrom!(this.store.view(w), { id: n.id, question: n.question, askedAt: n.created_at }, this.ctx(w, worker, mod, mod.role, false));
        if (!got?.text?.trim() || this.store.needs(n.id)?.status !== "open") return;
        this.store.tx(() => {
          this.store.resolveNeeds(n.id, "answered", { text: got.text });
          this.resume(n.work_id, n.stage, `Answered${got.by ? ` by ${got.by}` : ""} on ${w.origin_connector}: ${got.text.slice(0, 300)}`);
        });
      })()
        .catch((e) => this.log(`${worker.id}: looking for an answer to #${n.id}: ${(e as Error).message}`))
        .finally(() => this.checkingAnswers.delete(n.id));
      out.push(this.track(run));
    }
    return out;
  }

  private machineCap() {
    return this.store.setting("machineCap", 4);
  }
  private busy(worker: string) {
    let n = 0;
    for (const r of this.running.values()) if (r.worker === worker) n++;
    return n;
  }

  private setReason(w: WorkRow, reason: string | null, stage?: Stage) {
    if (w.reason === reason && (!stage || stage === w.stage)) return;
    if (stage && stage !== w.stage) this.store.move(w.id, stage, { reason }, reason ?? undefined);
    else {
      this.store.update(w.id, { reason });
      if (reason) this.store.event(w.id, "note", reason);
    }
  }

  private dispatch(w: WorkRow, now: number) {
    if (w.stage === "needs_you") return;
    if (w.not_before && w.not_before > now) return;
    const p = this.store.getConfig("pipeline", w.pipeline);
    if (!p) return this.setReason(w, `Pipeline "${w.pipeline}" no longer exists.`);
    const forced = w.force === FORCE_ALL;
    const go = w.force !== 0;
    if (!forced && this.onHold(p)) return;
    if (!go && !p.automation) return this.setReason(w, `Automation is off for ${p.name}; start it with "work start-now".`);
    if (!forced && this.running.size >= this.machineCap()) return;

    let workerId: string | null;
    let role: Role;
    switch (w.stage) {
      case "intake":
      case "triaging":
        ((workerId = w.triage_worker), (role = "triage"));
        break;
      case "ready":
      case "waiting": {
        const r = this.route(w, p, forced, go);
        if (!r.builder) return this.setReason(w, r.wait!, "waiting");
        this.store.move(w.id, "building", { builder: r.builder.id, outlet: r.outlet ?? null, monitor: r.monitor ?? null, reason: null }, `Routed to ${r.builder.name}.`);
        w = this.store.work(w.id)!;
        ((workerId = r.builder.id), (role = "builder"));
        break;
      }
      case "building":
        ((workerId = w.builder), (role = "builder"));
        break;
      case "delivering":
        ((workerId = w.outlet), (role = "outlet"));
        break;
      case "monitoring":
        ((workerId = w.monitor), (role = "monitor"));
        break;
      default:
        return;
    }
    const worker = workerId ? this.store.getConfig("worker", workerId) : undefined;
    if (!worker) return this.setReason(w, `Worker "${workerId}" no longer exists.`);
    if (!worker.enabled) return this.setReason(w, `${worker.name} is turned off.`);
    if (!go && !worker.automation) return this.setReason(w, `Automation is off for ${worker.name}; start it with "work start-now".`);
    if (!forced && this.busy(worker.id) >= worker.cap) return this.setReason(w, `Waiting for ${worker.name} (${worker.cap} at a time).`);
    const mod = this.d.registry.workers.get(worker.module);
    if (!mod) return this.setReason(w, `Worker module "${worker.module}" isn't installed.`);
    if (this.overItemBudget(w)) return;
    this.start(w, worker, mod, role);
  }

  /** When the item's cost has reached its ceiling, stops it and asks you; true when it did. */
  private overItemBudget(w: WorkRow) {
    const ceiling = this.ai.budgets.itemCeiling(w);
    if (ceiling == null) return false;
    const spent = this.ai.budgets.itemSpent(w.id);
    if (spent < ceiling) return false;
    const step = this.itemBudgetStep(w);
    const q = `This work has cost ${fmtUsd(spent)}, reaching its ${fmtUsd(ceiling)} ceiling. Continue (the ceiling goes up by ${fmtUsd(step)}), answer with a new ceiling in dollars, or stop it here?`;
    this.store.tx(() => {
      const nid = this.store.addNeeds(w.id, w.stage, BUDGET_ASKER, q, ["Continue", "Stop"], []);
      this.store.move(w.id, "needs_you", { resume_stage: w.stage, reason: null }, `Stopped at its cost ceiling: ${fmtUsd(spent)} of ${fmtUsd(ceiling)}.`);
      this.publish("needs.changed", { id: nid, workId: w.id });
    });
    return true;
  }

  /** How much Continue adds: the pipeline's or app's ceiling, else the item's own. */
  private itemBudgetStep(w: WorkRow) {
    return this.ai.budgets.itemCeiling({ budget_usd: null, pipeline: w.pipeline }) ?? w.budget_usd ?? 1;
  }

  /** Your answer to a cost-ceiling question: continue, a new ceiling, or stop (the item fails and keeps what it made). */
  private answerBudget(n: { id: number; work_id: number; stage: string }, a: { text?: string; choice?: string }) {
    const w = this.mustWork(n.work_id);
    const spent = this.ai.budgets.itemSpent(w.id);
    if (a.choice === "Stop") {
      this.store.tx(() => {
        this.store.resolveNeeds(n.id, "answered", a);
        this.store.consumeNeeds(n.id);
        this.store.update(w.id, { resume_stage: n.stage as Stage });
        this.finish(w.id, "failed", null, `Stopped by you at its cost ceiling (${fmtUsd(spent)} spent).`);
      });
      return;
    }
    let ceiling: number;
    if (a.choice === "Continue") ceiling = Math.max(spent, this.ai.budgets.itemCeiling(w) ?? 0) + this.itemBudgetStep(w);
    else {
      const v = Number(String(a.text ?? "").replace(/[$,\s]/g, ""));
      if (!Number.isFinite(v) || v <= spent) throw new Error(`Give a new ceiling above ${fmtUsd(spent)} in dollars, or choose Continue or Stop`);
      ceiling = v;
    }
    this.store.tx(() => {
      this.store.resolveNeeds(n.id, "answered", a);
      this.store.consumeNeeds(n.id);
      this.store.update(w.id, { budget_usd: ceiling });
      this.resume(w.id, n.stage as Stage, `You raised its cost ceiling to ${fmtUsd(ceiling)}.`);
    });
  }

  private route(w: WorkRow, p: PipelineConfig, forced: boolean, go: boolean): { builder?: WorkerConfig; outlet?: string; monitor?: string; wait?: string } {
    const r = p.routes.find((x) => x.type === w.type && (!x.target || x.target === w.target));
    const label = `"${w.type}"${w.target ? ` for ${w.target}` : ""}`;
    const builders = this.store.listConfig("worker").filter((x) => x.role === "builder");
    const candidates = (r?.builder ? builders.filter((b) => b.id === r.builder) : builders.filter((b) => b.accepts.some((a) => a.type === w.type && (!a.target || a.target === w.target))))
      .filter((b) => b.enabled)
      .sort((a, b) => b.priority - a.priority);
    if (p.routes.length && !r) return { wait: `This pipeline has no route for ${label}.` };
    if (!candidates.length) return { wait: `No builder takes ${label}.` };
    const free = candidates.find((b) => forced || ((go || b.automation) && this.busy(b.id) < b.cap));
    if (!free) {
      const allOff = !go && candidates.every((b) => !b.automation);
      return { wait: allOff ? `Automation is off for ${candidates.map((b) => b.name).join(", ")}.` : `All builders for ${label} are busy.` };
    }
    return { builder: free, outlet: r?.outlet, monitor: r?.monitor };
  }

  private pickFollower(role: "outlet" | "monitor", w: WorkRow, chosen: string | null): WorkerConfig | undefined {
    const all = this.store.listConfig("worker").filter((x) => x.role === role && x.enabled);
    if (chosen) return all.find((x) => x.id === chosen) ?? this.store.getConfig("worker", chosen);
    const kind = (JSON.parse(w.result ?? "null") as { kind?: string } | null)?.kind;
    return all.filter((x) => x.accepts.some((a) => a.type === kind && (!a.target || a.target === w.target))).sort((a, b) => b.priority - a.priority)[0];
  }

  // ───────────────────────── steps ─────────────────────────

  private start(w: WorkRow, worker: WorkerConfig, mod: WorkerModule, role: Role) {
    const stage = STEP_STAGE[role];
    const token = randomUUID();
    this.store.tx(() => {
      this.store.lease(w.id, token, stage, worker.id);
      if (w.stage !== stage) this.store.move(w.id, stage, { reason: null, force: 0 });
      else this.store.update(w.id, { reason: null, force: 0 });
    });
    const abort = new AbortController();
    this.running.set(w.id, { worker: worker.id, token, abort });
    const run = async () => {
      if (role === "builder") await this.decideVerify(w.id, token, worker);
      const ctx = this.ctx(this.store.work(w.id)!, worker, mod, role, false, abort.signal, true);
      const work = ctx.work;
      switch (role) {
        case "triage":
          return mod.triage!(work, ctx);
        case "builder":
          return mod.build!(work, ctx);
        case "outlet":
          return mod.deliver!(work, ctx);
        case "monitor":
          return mod.check!(work, ctx);
      }
    };
    const step = run()
      .then((out) => this.apply(w.id, token, worker, role, out as Outcome))
      .catch((e) => this.failed(w.id, token, e as Error))
      .catch((e) => this.log(`step ${w.id}: ${(e as Error).stack}`))
      .finally(() => {
        if (this.running.get(w.id)?.token === token) this.running.delete(w.id);
      });
    this.running.get(w.id)!.step = step;
    this.track(step);
  }

  /** True when the step that holds `token` is still the item's current step. */
  private current(id: number, token: string) {
    return this.store.leaseOf(id)?.token === token;
  }

  private async apply(id: number, token: string, worker: WorkerConfig, role: Role, out: Outcome) {
    if (this.stopping) return;
    if (!this.current(id, token)) {
      this.store.event(id, "note", `A late result from ${worker.name} was ignored (the work had moved on).`);
      return;
    }
    const stage = STEP_STAGE[role];
    if (!out || typeof out !== "object" || !("kind" in out)) return this.failed(id, token, new Error(`${worker.name} returned no outcome`));

    if (out.kind === "needs_you") {
      try {
        for (const a of out.actions ?? []) await this.gateway.checkProposal({ worker, pipeline: this.store.work(id)?.pipeline }, a.connector, a.tool, a.input);
      } catch (e) {
        return this.failed(id, token, e as Error);
      }
      if (!this.current(id, token)) return;
      this.store.tx(() => {
        this.store.dropLease(id);
        this.store.consumeAnswers(id, stage);
        const nid = this.store.addNeeds(id, stage, worker.id, out.question, out.choices, out.actions ?? []);
        this.store.move(id, "needs_you", { resume_stage: stage, attempts: 0, reason: null }, `${worker.name} ${out.actions?.length ? "asks for approval" : "has a question"}: ${out.question}`);
        this.publish("needs.changed", { id: nid, workId: id });
      });
      return;
    }

    const w = this.store.work(id)!;
    this.store.tx(() => {
      this.store.dropLease(id);
      this.store.consumeAnswers(id, stage);
      this.store.update(id, { attempts: 0, reason: null, not_before: null });
      const now = this.clock();
      switch (role) {
        case "triage":
          if (out.kind === "ready")
            this.store.move(
              id,
              "ready",
              { type: out.type, target: out.target ?? null, title: out.title ?? w.title, description: out.description, payload: JSON.stringify(out.payload ?? null) },
              `Triaged as ${out.type}${out.target ? ` for ${out.target}` : ""}.`,
            );
          else if (out.kind === "close") this.finish(id, "done", `closed: ${out.reason}`);
          else this.badOutcome(id, worker, out);
          break;
        case "builder":
          if (out.kind === "done") {
            this.store.update(id, { result: JSON.stringify(out.result), rework: null });
            const v = verifyOf(w);
            const asked = out.verify && typeof out.verify.reason === "string" ? (out.verify as { reason: string; checklist?: unknown }) : null;
            if (v?.required || asked) {
              const extra = Array.isArray(asked?.checklist) ? asked.checklist.filter((c): c is string => typeof c === "string") : [];
              const state: VerifyState = { required: true, reason: asked ? `${worker.name} asks for a check: ${asked.reason}` : v!.reason, checklist: [...(v?.checklist ?? []), ...extra] };
              this.store.move(id, "verifying", { verify: JSON.stringify(state) }, `Built (${out.result.kind}); waiting for you to check it. ${state.reason}`);
            } else this.toDelivery(id, `Built (${out.result.kind})`);
          } else this.badOutcome(id, worker, out);
          break;
        case "outlet":
          if (out.kind === "done") {
            const mon = this.pickFollower("monitor", w, w.monitor);
            if (mon) this.store.move(id, "monitoring", { monitor: mon.id, outcome: out.outcome ?? null, not_before: now + mon.intervalSec * 1000 }, `Delivered; ${mon.name} follows up.`);
            else this.finish(id, "done", out.outcome ?? "delivered");
          } else if (out.kind === "wait") this.store.update(id, { not_before: now + (out.nextSec ?? 300) * 1000 });
          else this.badOutcome(id, worker, out);
          break;
        case "monitor":
          if (out.kind === "done") this.finish(id, "done", out.outcome ?? w.outcome ?? "done");
          else if (out.kind === "wait") this.store.update(id, { not_before: now + (out.nextSec ?? worker.intervalSec) * 1000 });
          else if (out.kind === "rework") this.store.move(id, "building", { rework: out.reason, not_before: null }, `Sent back to the builder: ${out.reason}`);
          else this.badOutcome(id, worker, out);
          break;
      }
    });
  }

  /** After the build (and the owner's check): to the outlet, or done when there's none. */
  private toDelivery(id: number, what: string, set: Partial<WorkRow> = {}) {
    const w = this.store.work(id)!;
    const outlet = this.pickFollower("outlet", w, w.outlet);
    if (outlet) this.store.move(id, "delivering", { ...set, outlet: outlet.id }, `${what}; ${outlet.name} delivers it.`);
    else {
      if (Object.keys(set).length) this.store.update(id, set);
      this.finish(id, "done", `built (${(JSON.parse(w.result ?? "null") as { kind?: string } | null)?.kind ?? "?"})`);
    }
  }

  /**
   * Decides, once per item and before its first build, whether the owner checks it by hand: always,
   * or when the builder's rule (plain words) applies, as judged by the decision maker.
   */
  private async decideVerify(id: number, token: string, worker: WorkerConfig) {
    const v = worker.verify;
    const w = this.store.work(id)!;
    if (!v || v.mode === "off" || w.verify) return;
    const checklist = v.checklist.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    let state: VerifyState;
    if (v.mode === "always") state = { required: true, reason: `${worker.name} always has its work checked by you.`, checklist };
    else {
      if (!v.when.trim()) return;
      const p = this.store.getConfig("pipeline", w.pipeline);
      const r = await this.ai.decide(
        { overrides: [worker.models, p?.models] },
        {
          question: `Should the owner check this work by hand before it's delivered? Their rule: "${v.when.trim()}". Answer yes only if the rule applies to this work.`,
          choices: { yes: "The rule applies", no: "The rule doesn't apply" },
          context: verifyContext(w),
        },
        { pipeline: w.pipeline, worker: worker.id, stage: "building", workId: id },
      );
      const yes = r.choice === "yes";
      state = { required: yes, reason: `${yes ? "Your rule applies" : "Your rule doesn't apply"}: ${v.when.trim()}`, checklist };
    }
    if (!this.current(id, token)) return;
    this.store.update(id, { verify: JSON.stringify(state) });
    this.store.event(id, "verify", state.required ? `You'll check this before it's delivered. ${state.reason}` : `No check by hand needed. ${state.reason}`);
  }

  private badOutcome(_id: number, worker: WorkerConfig, out: { kind: string }) {
    throw new Error(`${worker.name} returned "${out.kind}", which a ${worker.role} can't return`);
  }

  private failed(id: number, token: string, e: Error) {
    if (this.stopping || !this.current(id, token)) return;
    const w = this.store.work(id)!;
    // A provider that hit its usage limit or lost its sign-in holds the step; that costs no retry.
    // It's decided by the error and the provider that served the call: a provider just paused is
    // tried again soon, when routing can fail over or pick another.
    const code = (e as { code?: string }).code;
    const servedBy = (e as { provider?: string }).provider;
    const held =
      e instanceof ProviderBlocked
        ? e
        : code === "usage_limit" || code === "signed_out"
          ? new ProviderBlocked(e.message, code, Math.min(this.clock() + 60_000, this.ai.blocked(servedBy)?.until ?? Infinity))
          : null;
    if (held) {
      this.store.tx(() => {
        this.store.dropLease(id);
        this.store.update(id, { not_before: held.until, reason: held.message });
        this.store.event(id, "hold", held.message);
      });
      return;
    }
    const p = this.store.getConfig("pipeline", w.pipeline);
    const delays = p?.retries ?? [60, 600];
    const attempts = w.attempts + 1;
    const msg = e.message || String(e);
    this.store.tx(() => {
      this.store.dropLease(id);
      if (attempts <= delays.length) {
        const sec = delays[attempts - 1]!;
        this.store.update(id, { attempts, not_before: this.clock() + sec * 1000, reason: msg });
        this.store.event(id, "error", `Failed: ${msg}. Retrying in ${fmtDelay(sec)} (${attempts} of ${delays.length}).`);
      } else {
        this.store.update(id, { attempts, resume_stage: w.stage });
        this.finish(id, "failed", null, `Failed after ${attempts} tries: ${msg}`);
      }
    });
  }

  /** Ends the work: final stage; for done and cancelled, the external claim is released and workers' cleanup runs. */
  private finish(id: number, stage: "done" | "failed" | "cancelled", outcome: string | null, note?: string, step?: Promise<unknown>) {
    const w = this.store.work(id)!;
    this.store.tx(() => {
      this.store.dropLease(id);
      this.store.withdrawNeeds(id);
      this.store.move(id, stage, { outcome, reason: stage === "failed" ? (note ?? outcome) : null, not_before: null }, note ?? (stage === "done" ? `Done: ${outcome}` : `Cancelled.`));
    });
    this.running.delete(id);
    this.stopPreview(id);
    // A failed item may be retried, so it keeps its claim and workspace until it's done or cancelled.
    if (stage === "failed") return;
    this.track(
      (stage === "cancelled" ? this.settled(step).then(() => this.undoAll(w)) : Promise.resolve()).then(() => this.afterFinish(w)).catch((e) => this.log(`cleanup ${id}: ${(e as Error).message}`)),
    );
  }

  private async afterFinish(w: WorkRow) {
    const p = this.store.getConfig("pipeline", w.pipeline);
    if (p?.claim) {
      const impl = await this.gateway.instance(w.origin_connector, w.pipeline).catch(() => null);
      await impl?.release?.(w.origin_ref, p.claim.method, this.machineId);
    }
    const fresh = this.store.work(w.id)!;
    for (const wid of new Set([fresh.triage_worker, fresh.builder, fresh.outlet, fresh.monitor])) {
      const worker = wid ? this.store.getConfig("worker", wid) : undefined;
      const mod = worker && this.d.registry.workers.get(worker.module);
      if (worker && mod?.cleanup) {
        const role = worker.role === "builder" ? "builder" : worker.role;
        await mod.cleanup(this.store.view(fresh), this.ctx(fresh, worker, mod, role, false)).catch((e: Error) => this.store.event(w.id, "error", `${worker.name} cleanup failed: ${e.message}`));
      }
    }
    this.store.update(w.id, { cleaned: 1 });
  }

  /**
   * The worker's config with its file prompts read in, and the prompt versions in use. A file that
   * can't be read fails a step (`strict`); elsewhere (cleanup, undo) the saved text is used.
   */
  private withPrompts(worker: WorkerConfig, mod: WorkerModule, strict: boolean): { config: Record<string, unknown>; used: Record<string, string> } {
    const config = { ...((worker.config ?? {}) as Record<string, unknown>) };
    const used: Record<string, string> = {};
    for (const key of mod.prompts ?? []) {
      const file = worker.promptFiles?.[key];
      if (file) {
        try {
          const full = path.resolve(file);
          if (fs.statSync(full).size > PROMPT_FILE_MAX) throw new Error(`it's over ${PROMPT_FILE_MAX / 1024} KB`);
          config[key] = fs.readFileSync(full, "utf8");
          used[key] = `v${this.store.notePrompt(worker.id, key, config[key] as string, `file:${full}`)}`;
        } catch (e) {
          if (strict) throw new Error(`${worker.name}'s ${key} prompt file ${file} can't be read: ${(e as Error).message}`);
        }
      } else if (typeof config[key] === "string" && config[key]) used[key] = `v${this.store.notePrompt(worker.id, key, config[key] as string, "app")}`;
    }
    return { config, used };
  }

  private ctx(w: WorkRow, worker: WorkerConfig, mod: WorkerModule, role: Role, dryRun: boolean, signal: AbortSignal = new AbortController().signal, step = false): Ctx {
    const stage = STEP_STAGE[role];
    const p = this.withPrompts(worker, mod, step);
    const config = mod.configSchema ? mod.configSchema(z).parse(p.config) : p.config;
    const meta = { pipeline: w.pipeline, worker: worker.id, stage, workId: w.id, prompts: p.used };
    const route = (pref?: RouteReq["pref"]): RouteReq => ({ provider: worker.provider, overrides: [worker.models, this.store.getConfig("pipeline", w.pipeline)?.models], pref });
    const scratch = new Map<string, unknown>();
    const state = {
      get: <T>(k: string) => (dryRun ? scratch.get(k) : this.store.getState(w.id, worker.id, k)) as T | undefined,
      set: (k: string, v: unknown) => (dryRun ? void scratch.set(k, v) : this.store.setState(w.id, worker.id, k, v)),
    };
    const dir = path.join(this.d.home, "workspaces", String(w.id));
    return {
      work: this.store.view(w),
      worker: { id: worker.id, name: worker.name, config },
      answers: this.store.answers(w.id, stage),
      ai: {
        ask: (o) => this.ai.ask(route(o.model), o, { ...meta, task: o.task ?? (role === "triage" ? "understand" : "quick") }),
        run: (o) => {
          const { model, ...rest } = o;
          return this.aiRun(w, worker, stage, dryRun, signal, state, { ...rest, cwd: o.cwd ?? (fs.mkdirSync(dir, { recursive: true }), dir) }, { ...meta, task: o.task ?? TASK[role] }, route(model));
        },
        image: (o) => {
          if (dryRun) throw new Error("Images aren't generated in a test run");
          const { model, ...req } = o;
          return this.ai.image(route(model), req, meta);
        },
        decide: (o) => this.ai.decide({ overrides: [worker.models, this.store.getConfig("pipeline", w.pipeline)?.models] }, o, meta),
        models: () => this.ai.available(),
      },
      connectors: {
        get: (id) => this.gateway.handle({ worker, dryRun, workId: w.id, pipeline: w.pipeline }, id),
        list: () =>
          [...new Set(worker.grants.map((g) => g.connector))].map((id) => {
            const c = this.store.getConfig("connector", id);
            return { id, name: c?.name ?? id, type: c?.type ?? "?", access: this.gateway.grantOf(worker, id)! };
          }),
      },
      state,
      once: async <T>(key: string, fn: () => Promise<T>) => {
        const k = `once:${key}`;
        const saved = state.get<{ value: T }>(k);
        if (saved) return saved.value;
        const value = await fn();
        state.set(k, { value });
        return value;
      },
      secrets: { get: (n) => this.d.secrets.get(secretName("worker", worker.id, n)) },
      log: (m) => (dryRun ? this.log(`[dry run ${worker.id}] ${m}`) : this.store.event(w.id, "log", `${worker.name}: ${m}`)),
      created: (l) => {
        if (dryRun) return;
        this.store.tx(() => {
          this.recordCreated(w.id, { ...l, created: true });
          this.store.event(w.id, "created", `${worker.name} made ${l.role} ${l.title ?? l.ref}`, { connector: l.connector, ref: l.ref, url: l.url });
        });
      },
      workspace: {
        dir: () => {
          fs.mkdirSync(dir, { recursive: true });
          return dir;
        },
      },
      z,
      dryRun,
      routes: this.routesFor(w.pipeline),
    };
  }

  /** The (type, target) pairs a pipeline can route: its own routes, then what enabled builders accept. */
  routesFor(pipelineId: string): Ctx["routes"] {
    const p = this.store.getConfig("pipeline", pipelineId);
    const out: Ctx["routes"] = [];
    const add = (r: { type: string; target?: string; description?: string }) => {
      const hit = out.find((x) => x.type === r.type && x.target === r.target);
      if (hit) hit.description ??= r.description;
      else out.push({ type: r.type, ...(r.target ? { target: r.target } : {}), ...(r.description ? { description: r.description } : {}) });
    };
    const builders = this.store.listConfig("worker").filter((b) => b.role === "builder" && b.enabled);
    // A pipeline that names its routes offers only those: another pipeline's builders (which may
    // not even be granted this pipeline's connectors) never take its work. Builders' own
    // descriptions fill in what a route doesn't say. With no routes, every enabled builder's kinds.
    if (p?.routes.length) {
      for (const r of p.routes) {
        const from = builders.filter((b) => (r.builder ? b.id === r.builder : true)).flatMap((b) => b.accepts).find((a) => a.type === r.type && (!a.target || !r.target || a.target === r.target));
        add({ ...r, description: r.description ?? from?.description });
      }
    } else for (const b of builders) for (const a of b.accepts) add(a);
    return out;
  }

  /**
   * One agent run. Its session id is saved before it starts, so a step that runs again after a
   * restart or an error resumes that session instead of starting over. The worker's granted
   * connectors reach the run through the MCP bridge, with a token that ends with the run.
   */
  private async aiRun(
    w: WorkRow,
    worker: WorkerConfig,
    stage: Stage,
    dryRun: boolean,
    signal: AbortSignal,
    state: { get<T>(k: string): T | undefined; set(k: string, v: unknown): void },
    o: RunRequest & { task?: string },
    meta: { pipeline: string; worker: string; stage: string; workId: number; task: string },
    route: RouteReq = { provider: worker.provider },
  ) {
    const key = `ai.run:${stage}:${o.key ?? "run"}`;
    const rec = state.get<{ sessionId: string; status: "running" | "failed" | "done"; cwd: string }>(key);
    // Tool calls are kept with the run, so a resumed run still reports what it did before.
    const callsKey = `${key}:calls`;
    const calls: ToolCall[] = rec && rec.status !== "done" && !o.resume ? (state.get<ToolCall[]>(callsKey) ?? []) : [];
    state.set(callsKey, calls);
    let sessionId: string;
    let resume = false;
    let prompt = o.prompt;
    let cwd = o.cwd;
    if (o.resume) {
      ((sessionId = o.resume), (resume = true));
    } else if (rec && rec.status !== "done") {
      ((sessionId = rec.sessionId), (resume = true), (cwd = rec.cwd), (prompt = RESUME_NUDGE));
    } else sessionId = randomUUID();
    state.set(key, { sessionId, status: "running", cwd });

    const granted = [...new Set(worker.grants.map((g) => g.connector))];
    const wanted = o.connectors ?? granted;
    for (const c of wanted) if (!granted.includes(c)) throw new Error(`${worker.name} has no grant for connector "${c}"`);
    const launcher = wanted.length ? this.d.bridge?.() : null;
    if (o.connectors?.length && !launcher) throw new Error("Connectors can't be used in this run: the MCP bridge isn't available");
    let token: string | null = null;
    const tools = [...(o.tools ?? DEFAULT_RUN_TOOLS)];
    const allowed = [...tools];
    const denied: string[] = [];
    const notes: string[] = [];
    // Connectors may turn on the provider's own tools (e.g. native web search) and add a note to
    // the run's instructions (e.g. that their content is untrusted).
    for (const c of wanted) {
      const impl = await this.gateway.instance(c, w.pipeline);
      if (impl.instructions) notes.push(impl.instructions);
      const rt = await impl.runTools?.();
      if (rt) (tools.push(...rt.tools), allowed.push(...rt.allowed), denied.push(...(rt.denied ?? [])));
    }
    const system = [o.system, ...new Set(notes)].filter(Boolean).join("\n\n") || undefined;
    const mcpServers: Record<string, McpServer> = {};
    if (launcher) {
      token = this.bridges.open({
        worker,
        dryRun,
        connectors: wanted,
        workId: w.id,
        pipeline: w.pipeline,
        onCall: (c) => {
          calls.push({ connector: c.connector, tool: c.tool, access: c.access, input: c.input, ok: c.ok, ...(c.error ? { error: c.error } : {}) });
          state.set(callsKey, calls);
          if (!dryRun) this.store.event(w.id, "tool", `${worker.name} used ${c.connector}/${c.tool}${c.ok ? "" : ` (failed: ${c.error})`}`);
        },
      });
      allowed.push(...(await this.bridges.toolNames(token)));
      mcpServers[BRIDGE_SERVER] = { ...launcher, env: { ...launcher.env, NIGHT_SHIFT_BRIDGE_TOKEN: token } };
    }
    const transcriptPath = path.join(this.d.home, "transcripts", String(w.id), `${sessionId}.jsonl`);
    if (!dryRun) this.store.event(w.id, "run", `${worker.name} ${resume ? "resumed" : "started"} an AI run (session ${sessionId}).`, { sessionId, resume });
    try {
      const r = await this.ai.run(
        route,
        {
          prompt,
          cwd,
          system,
          sessionId,
          resume,
          tools,
          allowedTools: [...new Set(allowed)],
          ...(denied.length ? { deniedTools: [...new Set(denied)] } : {}),
          mcpServers,
          transcriptPath,
          dryRun,
          signal,
          onEvent: (e) => {
            // The provider's own web tools don't pass through the bridge; record them here.
            if (!dryRun && e.type === "tool" && /^(WebSearch|WebFetch)\b/.test(e.text ?? "")) this.store.event(w.id, "tool", `${worker.name} used ${(e.text ?? "").slice(0, 300)}`);
            this.publish("run.event", { workId: w.id, sessionId, ...e });
            o.onEvent?.(e);
          },
        },
        meta,
      );
      // Claude Code may hand back a different id; follow it.
      state.set(key, { sessionId: r.sessionId ?? sessionId, status: "done", cwd });
      return { ...r, toolCalls: [...calls] };
    } catch (e) {
      if ((e as { code?: string }).code !== "aborted") state.set(key, { sessionId: (e as { sessionId?: string }).sessionId ?? sessionId, status: "failed", cwd });
      throw e;
    } finally {
      if (token) this.bridges.revoke(token);
    }
  }

  // ───────────────────────── intake ─────────────────────────

  private pollDue(p: PipelineConfig, now: number, force: boolean, woken?: Set<string>): Promise<unknown>[] {
    const started: Promise<unknown>[] = [];
    p.intake.forEach((ik, idx) => {
      const key = `${p.id}:${idx}`;
      const wake = woken?.has(ik.connector) ?? false;
      if (this.polling.has(key)) {
        // A poll already running may have missed what the connector just saw: ask again next tick.
        if (wake) this.woken.add(ik.connector);
        return;
      }
      const st = this.store.intakeState(p.id, idx);
      if (!force && !wake && st.last_poll !== null && now < st.last_poll + ik.intervalSec * 1000) return;
      this.polling.add(key);
      const run = this.track(
        this.pollOne(p, idx, st.cursor, now)
          .then(() => this.attention.delete(`intake:${key}`))
          .catch((e) => {
            this.attention.set(`intake:${key}`, { at: this.clock(), text: `${p.name}: can't read ${ik.connector}: ${(e as Error).message}` });
            this.store.setIntakeState(p.id, idx, st.cursor, now);
            this.log(`intake ${key}: ${(e as Error).message}`);
          })
          .finally(() => this.polling.delete(key)),
      );
      started.push(run);
    });
    return started;
  }

  /** Polls a pipeline's intakes now, whatever its automation and intervals. */
  async checkNow(pipelineId: string) {
    const p = this.store.getConfig("pipeline", pipelineId);
    if (!p) throw new Error(`No pipeline "${pipelineId}"`);
    // Waits for these polls only, not for steps that are running.
    await Promise.allSettled(this.pollDue(p, this.clock(), true));
  }

  private async pollOne(p: PipelineConfig, idx: number, cursor: string | null, now: number) {
    const ik = p.intake[idx]!;
    const impl = await this.gateway.instance(ik.connector, p.id);
    if (!impl.intake) throw new Error(`connector "${ik.connector}" has no intake`);
    const r = await impl.intake.poll(ik.query, cursor);
    for (const item of r.items) await this.take(p, ik.connector, impl, item);
    this.store.setIntakeState(p.id, idx, r.cursor, now);
  }

  private async take(p: PipelineConfig, connector: string, impl: Awaited<ReturnType<Gateway["instance"]>>, item: IntakeItem) {
    const seen = this.store.seen(p.id, connector, item.ref);
    if (seen) {
      if (!item.version || seen.version === item.version) return;
      const type = this.d.registry.connectors.get(this.store.getConfig("connector", connector)?.type ?? "");
      const rule = p.changedItems ?? type?.changedItems ?? "ignore";
      if (rule === "ignore" || (rule === "append" && !seen.work_id)) return this.store.markSeen(p.id, connector, item.ref, item.version, seen.work_id ?? 0);
      if (rule === "append") {
        this.store.tx(() => {
          this.store.event(seen.work_id!, "origin", `Changed in ${connector}: ${item.title}`, { body: item.body, data: item.data });
          this.store.markSeen(p.id, connector, item.ref, item.version!, seen.work_id!);
        });
        return;
      }
    }
    if (p.claim) {
      if (!impl.claim || !(impl.claimMethods ?? []).includes(p.claim.method)) throw new Error(`connector "${connector}" can't claim with "${p.claim.method}"`);
      if (!(await impl.claim(item.ref, p.claim.method, this.machineId))) {
        this.log(`${p.id}: ${connector}/${item.ref} is claimed elsewhere; skipped`);
        return;
      }
    }
    this.store.tx(() => {
      const id = this.store.createWork({
        pipeline: p.id,
        origin: { connector, ref: item.ref, url: item.url, data: item.data },
        title: item.title,
        description: item.body,
        triageWorker: p.triage,
      });
      this.store.markSeen(p.id, connector, item.ref, item.version ?? null, id);
      this.publish("work.changed", { id, stage: "intake", from: null });
    });
  }

  // ───────────────────────── owner actions ─────────────────────────

  answer(needsId: number, a: { text?: string; choice?: string }) {
    const n = this.openNeeds(needsId);
    if (n.worker === BUDGET_ASKER) return this.answerBudget(n, a);
    if (this.store.actions(needsId).length) throw new Error("This is an approval; approve or reject it.");
    if (n.question && a.choice !== undefined && n.choices && !(JSON.parse(n.choices) as string[]).includes(a.choice)) throw new Error(`Choose one of: ${JSON.parse(n.choices).join(", ")}`);
    this.store.tx(() => {
      this.store.resolveNeeds(needsId, "answered", a);
      this.resume(n.work_id, n.stage, `Answered: ${a.choice ?? a.text ?? ""}`);
    });
  }

  reject(needsId: number, note?: string) {
    const n = this.openNeeds(needsId);
    this.store.tx(() => {
      this.store.resolveNeeds(needsId, "rejected", { approved: false, text: note });
      this.resume(n.work_id, n.stage, `Rejected${note ? `: ${note}` : ""}.`);
    });
  }

  /** Runs the approved writes once each, in order, through the worker's grants, then resumes the step. */
  async approve(needsId: number) {
    const n = this.openNeeds(needsId);
    if (this.approving.has(needsId)) throw new Error("Already being approved");
    const worker = this.store.getConfig("worker", n.worker);
    if (!worker) throw new Error(`Worker "${n.worker}" no longer exists`);
    this.approving.add(needsId);
    // The item can be cancelled while an action runs; after that nothing here may move it.
    const stillWaiting = () => this.store.needs(needsId)?.status === "open" && this.store.work(n.work_id)?.stage === "needs_you";
    try {
      const results: unknown[] = [];
      const done: string[] = [];
      for (const a of this.store.actions(needsId)) {
        if (a.status === "done") {
          results.push(JSON.parse(a.result ?? "null"));
          done.push(a.summary);
          continue;
        }
        if (a.status !== "pending") throw new Error(`Action "${a.summary}" is ${a.status}`);
        if (!stillWaiting()) throw new Error(`#${needsId} is no longer waiting for approval`);
        this.store.setAction(a.id, "executing");
        let result: unknown;
        try {
          result = await this.gateway.call({ worker, workId: n.work_id, pipeline: this.store.work(n.work_id)?.pipeline }, a.connector, a.tool, JSON.parse(a.input));
        } catch (e) {
          const msg = (e as Error).message;
          const already = done.length ? ` Already done: ${done.map((d) => `"${d}"`).join(", ")}.` : "";
          this.store.tx(() => {
            this.store.setAction(a.id, "failed", undefined, msg);
            if (!stillWaiting()) return this.store.event(n.work_id, "error", `Approved action "${a.summary}" failed after the work moved on: ${msg}`);
            this.store.resolveNeeds(needsId, "failed", { approved: true, text: msg });
            const reason = `Approved action failed: "${a.summary}": ${msg}.${already}`;
            this.store.move(n.work_id, "failed", { reason, resume_stage: n.stage }, reason);
          });
          throw new Error(`"${a.summary}" failed: ${msg}.${already}`);
        }
        const moved = !stillWaiting();
        this.store.tx(() => {
          this.store.setAction(a.id, "done", result);
          const link = a.link ? (JSON.parse(a.link) as NonNullable<ProposedAction["link"]>) : null;
          const r = result as { ref?: unknown; url?: string; title?: string; existing?: boolean } | null;
          if (link && r && (typeof r.ref === "string" || typeof r.ref === "number")) {
            const ref = String(r.ref);
            // Something that already existed (an open PR found, not opened) isn't undone on cancel.
            const undo = link.undo && !r.existing ? { tool: link.undo.tool, input: { ref, ...link.undo.input }, summary: link.undo.summary ?? `${link.undo.tool} ${ref}` } : undefined;
            this.recordCreated(n.work_id, { connector: a.connector, ref, url: r.url, title: r.title, role: link.role, created: true, ...(undo ? { undo } : {}) } satisfies Link);
          }
          this.store.event(n.work_id, "action", moved ? `Done after the work moved on: ${a.summary}` : `Done: ${a.summary}`, result);
        });
        if (moved) return;
        results.push(result);
        done.push(a.summary);
      }
      this.store.tx(() => {
        if (!stillWaiting()) return;
        this.store.resolveNeeds(needsId, "approved", { approved: true, results });
        this.resume(n.work_id, n.stage, "Approved.");
      });
    } finally {
      this.approving.delete(needsId);
    }
  }

  private openNeeds(id: number) {
    const n = this.store.needs(id);
    if (!n) throw new Error(`No question or approval #${id}`);
    if (n.status !== "open") throw new Error(`#${id} is already ${n.status}`);
    return n;
  }

  /** Your answer is the go-ahead for the step it unblocks, even with automation off. The global pause and caps still hold. */
  private resume(workId: number, stage: Stage, note: string) {
    this.store.move(workId, stage, { resume_stage: null, not_before: null, force: FORCE_ANSWER, reason: null }, note);
    this.publish("needs.changed", { workId });
  }

  // ───────────────────────── verify (the owner's check) ─────────────────────────

  private mustVerify(id: number) {
    const w = this.mustWork(id);
    if (w.stage !== "verifying") throw new Error(`#${id} isn't waiting for your check (it's ${w.stage})`);
    if (this.held.has(id)) throw new Error("You have its session open in Claude Code; close that window first");
    if (this.chatting.has(id)) throw new Error("It's still answering your message; wait for the reply or stop it");
    return w;
  }

  /**
   * Sends a message into the build's own session (resumed, not a copy) while it waits for your
   * check. The reply streams on `run.event` (with `chat: true`) and lands on the timeline. One
   * message at a time; approve and request changes wait for the reply.
   */
  verifyChat(id: number, text: string) {
    const msg = text?.trim();
    if (!msg) throw new Error("Write a message");
    const w = this.mustVerify(id);
    const worker = w.builder ? this.store.getConfig("worker", w.builder) : undefined;
    if (!worker) throw new Error("The builder that made this is gone");
    const s = this.buildSession(id);
    if (!s) throw new Error("This work has no AI session to talk to");
    const cwd = this.workDir(id);
    const ac = new AbortController();
    this.chatting.set(id, ac);
    this.store.event(id, "verify", `You asked: ${msg}`);
    this.publish("work.changed", { id, stage: w.stage, from: w.stage });
    const tools = [...DEFAULT_RUN_TOOLS];
    const reply = this.ai
      .run(
        { provider: worker.provider, overrides: [worker.models, this.store.getConfig("pipeline", w.pipeline)?.models] },
        {
          prompt: msg,
          cwd,
          sessionId: s.session,
          resume: true,
          tools,
          allowedTools: tools,
          mcpServers: {},
          transcriptPath: path.join(this.d.home, "transcripts", String(id), `${s.session}.jsonl`),
          dryRun: false,
          signal: ac.signal,
          onEvent: (e) => this.publish("run.event", { workId: id, sessionId: s.session, chat: true, ...e }),
        },
        { pipeline: w.pipeline, worker: worker.id, stage: "verifying", workId: id, task: "build" },
      )
      .then((r) => void this.store.event(id, "verify", `Reply: ${r.text.trim().slice(0, 4000) || "(no text)"}`))
      .catch((e) => {
        const stopped = (e as { code?: string }).code === "aborted";
        this.store.event(id, stopped ? "note" : "error", stopped ? "You stopped the reply." : `The reply failed: ${(e as Error).message}`);
      })
      .finally(() => {
        this.chatting.delete(id);
        this.publish("work.changed", { id, stage: w.stage, from: w.stage });
      });
    this.track(reply);
    return { session: s.session };
  }

  /** Stops a verify chat's reply. */
  verifyChatStop(id: number) {
    const c = this.chatting.get(id);
    if (!c) return false;
    c.abort();
    return true;
  }

  isChatting(id: number) {
    return this.chatting.has(id);
  }

  /** You checked the work and it's good: it goes on to delivery. */
  verifyApprove(id: number, note?: string) {
    this.mustVerify(id);
    this.stopPreview(id);
    this.store.tx(() => {
      this.store.event(id, "verify", `You checked it and approved${note ? `: ${note}` : "."}`);
      this.toDelivery(id, "Checked by you", { force: FORCE_ANSWER, reason: null, not_before: null });
    });
    this.publish("needs.changed", { workId: id });
  }

  /** You checked the work and want changes: your notes go to the builder, which resumes its session. */
  verifyChanges(id: number, notes: string) {
    if (!notes?.trim()) throw new Error("Say what to change");
    this.mustVerify(id);
    this.stopPreview(id);
    this.store.move(id, "building", { rework: `The owner checked your work by hand and asks for changes:\n${notes.trim()}`, force: FORCE_ANSWER, reason: null, not_before: null }, `You asked for changes: ${notes.trim()}`);
    this.publish("needs.changed", { workId: id });
  }

  /** The folder the work was built in: the builder's worktree when its result names one, else the item's workspace. */
  workDir(id: number) {
    const w = this.mustWork(id);
    const data = (JSON.parse(w.result ?? "null") as { data?: { worktree?: unknown } } | null)?.data;
    const dir = typeof data?.worktree === "string" ? data.worktree : path.join(this.d.home, "workspaces", String(id));
    if (!fs.existsSync(dir)) throw new Error(`The work's folder is gone: ${dir}`);
    return dir;
  }

  /** Starts the builder's preview command in the work's folder (stopping one already running). */
  startPreview(id: number) {
    const w = this.mustWork(id);
    const worker = w.builder ? this.store.getConfig("worker", w.builder) : undefined;
    const pv = worker?.verify?.preview;
    if (!pv) throw new Error(`${worker?.name ?? "The builder"} has no preview command set`);
    const cwd = this.workDir(id);
    this.stopPreview(id);
    const child = spawn(pv.command, pv.args, { cwd, stdio: "ignore", windowsHide: true, shell: false });
    this.previews.set(id, child);
    child.on("error", (e) => this.store.event(id, "error", `The preview didn't start: ${e.message}`));
    child.on("exit", (code) => {
      if (this.previews.get(id) === child) this.previews.delete(id);
      this.store.event(id, "note", `The preview stopped${code !== null ? ` (exit ${code})` : ""}.`);
    });
    this.store.event(id, "verify", `Started the preview: ${[pv.command, ...pv.args].join(" ")}`);
    return { started: true, cwd };
  }

  stopPreview(id: number) {
    const c = this.previews.get(id);
    if (!c) return false;
    this.previews.delete(id);
    if (process.platform === "win32" && c.pid) execFile("taskkill", ["/pid", String(c.pid), "/t", "/f"], () => {});
    else c.kill();
    return true;
  }

  previewRunning(id: number) {
    return this.previews.has(id);
  }

  /** Opens the work's folder in the system's file manager. */
  openFolder(id: number) {
    const dir = this.workDir(id);
    const opener = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
    execFile(opener, [dir], () => {});
    return { dir };
  }

  /** The builder's latest AI session for this work and the provider that ran it. */
  buildSession(id: number) {
    const w = this.mustWork(id);
    const data = (JSON.parse(w.result ?? "null") as { data?: { session?: unknown } } | null)?.data;
    const row = this.d.db
      .prepare("SELECT provider, session_id FROM ai_calls WHERE work_id = ? AND stage IN ('building', 'verifying') AND session_id IS NOT NULL ORDER BY id DESC LIMIT 1")
      .get(id) as { provider: string; session_id: string } | undefined;
    const session = typeof data?.session === "string" ? data.session : row?.session_id;
    if (!session) return null;
    const provider = (this.d.db.prepare("SELECT provider FROM ai_calls WHERE work_id = ? AND session_id = ? ORDER BY id DESC LIMIT 1").get(id, session) as { provider: string } | undefined)?.provider ?? row?.provider;
    return provider ? { session, provider } : null;
  }

  /**
   * Opens the build's own session for you to continue by hand (the same session, not a copy).
   * While it's open the work is held by you: Night Shift doesn't run it, and approve or request
   * changes wait until you close the window.
   */
  async openSession(id: number) {
    const w = this.mustWork(id);
    if (w.stage !== "verifying") throw new Error(`#${id} isn't waiting for your check`);
    if (this.held.has(id)) throw new Error("It's already open");
    if (this.chatting.has(id)) throw new Error("It's still answering your message; wait for the reply or stop it");
    const s = this.buildSession(id);
    if (!s) throw new Error("This work has no AI session to open");
    const cwd = this.workDir(id);
    this.held.add(id);
    this.store.event(id, "verify", "You opened its session to work on it by hand. Night Shift won't run it until you close that window.");
    this.publish("work.changed", { id, stage: w.stage, from: w.stage });
    const done = this.ai
      .openSession(s.provider, s.session, cwd)
      .then(() => this.store.event(id, "verify", "You closed the session. Approve it, or ask for changes."))
      .catch((e) => {
        this.store.event(id, "error", `Couldn't open the session: ${(e as Error).message}`);
        throw e;
      })
      .finally(() => {
        this.held.delete(id);
        this.publish("work.changed", { id, stage: w.stage, from: w.stage });
      });
    this.track(done.catch(() => {}));
    return { session: s.session, cwd };
  }

  /** Lets work held by a provider or budget try again now (after a sign-in or a lifted pause). */
  wakeHeld() {
    const now = this.clock();
    let n = 0;
    for (const w of this.store.listWork({ active: true, limit: 100_000 })) {
      if (!w.not_before || w.not_before <= now || this.running.has(w.id)) continue;
      if (this.store.timeline(w.id).at(-1)?.kind !== "hold") continue;
      this.store.update(w.id, { not_before: null });
      n++;
    }
    return n;
  }

  /** Opens a provider's own sign-in; once it's signed in, work waiting on it goes on. */
  async signIn(provider: string) {
    const st = await this.ai.signIn(provider);
    if (st?.ok) this.wakeHeld();
    return st ?? { ok: false, detail: "unknown" };
  }

  isHeld(id: number) {
    return this.held.has(id);
  }

  retry(id: number) {
    const w = this.mustWork(id);
    if (this.running.has(id)) throw new Error("It's running");
    if (w.stage === "needs_you") throw new Error("It's waiting on you; answer it instead");
    if (w.stage === "done" || w.stage === "cancelled") throw new Error(`It's ${w.stage}`);
    if (w.stage === "failed") this.store.move(id, w.resume_stage ?? "intake", { attempts: 0, not_before: null, reason: null, resume_stage: null, cleaned: 0 }, "Retry requested.");
    else this.store.update(id, { not_before: null, attempts: 0 });
  }

  startNow(id: number) {
    const w = this.mustWork(id);
    if (FINAL.has(w.stage)) throw new Error(`It's ${w.stage}`);
    this.store.update(id, { force: FORCE_ALL, not_before: null });
    this.store.event(id, "note", "Start now requested.");
  }

  cancel(id: number) {
    const w = this.mustWork(id);
    if (w.stage === "done" || w.stage === "cancelled") throw new Error(`It's already ${w.stage}`);
    // Cancelling a failed item cleans up what it kept for a retry. Dropping the lease makes any
    // running step's result harmless, and its AI run is stopped.
    const r = this.running.get(id);
    r?.abort.abort();
    this.chatting.get(id)?.abort();
    this.finish(id, "cancelled", "cancelled", "Cancelled by you. Undoing what was done for it.", r?.step);
  }

  /** Waits for a stopped step to end (its writes land first), at most a minute. */
  private settled(step?: Promise<unknown>) {
    if (!step) return Promise.resolve();
    return new Promise<void>((res) => {
      const t = setTimeout(res, 60_000);
      t.unref?.();
      step.finally(() => (clearTimeout(t), res()));
    });
  }

  /**
   * Records something Night Shift made for the work. When the work was already cancelled (a write
   * that landed after the cancel), it's undone straight away instead.
   */
  private recordCreated(workId: number, link: Link) {
    const late = link.undo && this.store.work(workId)?.stage === "cancelled";
    const index = this.store.addLink(workId, late ? { ...link, undone: true } : link);
    if (!late || index === undefined) return;
    const u = link.undo!;
    this.track(
      this.gateway
        .callAsOwner(link.connector, u.tool, u.input, workId, this.store.work(workId)?.pipeline)
        .then(() => this.store.event(workId, "undo", `Undone (it landed after the cancel): ${u.summary}`))
        .catch((e) => this.store.event(workId, "error", `Couldn't undo "${u.summary}": ${(e as Error).message}`)),
    );
  }

  /** What cancelling would undo, and what it can't: the links Night Shift made for the work. */
  undoPlan(id: number) {
    const links = this.store.view(this.mustWork(id)).links;
    return {
      undo: links.filter((l) => l.created && l.undo && !l.undone).map((l) => ({ role: l.role, ref: l.ref, url: l.url, summary: l.undo!.summary })),
      manual: links.filter((l) => l.created && !l.undo).map((l) => ({ role: l.role, ref: l.ref, url: l.url, title: l.title })),
    };
  }

  /**
   * Cancel: each worker's own `undo`, newest stage first, then the recorded undo calls for what was
   * created, newest first. Every step is on the timeline; a failure doesn't stop the rest.
   */
  /** Tries again the undo calls that failed when a work item was cancelled. */
  async undoAgain(id: number) {
    const w = this.mustWork(id);
    if (w.stage !== "cancelled") throw new Error(`#${id} isn't cancelled`);
    const before = this.undoPlan(id).undo.length;
    await this.undoAll(w, true);
    const left = this.undoPlan(id).undo.length;
    return { undone: before - left, left };
  }

  private async undoAll(w: WorkRow, linksOnly = false) {
    const fresh = this.store.work(w.id)!;
    if (!linksOnly) for (const wid of [...new Set([fresh.monitor, fresh.outlet, fresh.builder, fresh.triage_worker])]) {
      const worker = wid ? this.store.getConfig("worker", wid) : undefined;
      const mod = worker && this.d.registry.workers.get(worker.module);
      if (!worker || !mod?.undo) continue;
      try {
        const lines = await mod.undo(this.store.view(fresh), this.ctx(fresh, worker, mod, worker.role === "builder" ? "builder" : worker.role, false));
        for (const l of lines) this.store.event(w.id, "undo", `${worker.name}: ${l}`);
      } catch (e) {
        this.store.event(w.id, "error", `${worker.name} couldn't undo its work: ${(e as Error).message}`);
      }
    }
    const links = this.store.view(this.store.work(w.id)!).links;
    for (let i = links.length - 1; i >= 0; i--) {
      const l = links[i]!;
      if (!l.created || l.undone) continue;
      if (!l.undo) {
        if (!linksOnly) this.store.event(w.id, "undo", `Not undone (no way to reverse it): ${l.role ?? "link"} ${l.title ?? l.ref}${l.url ? ` ${l.url}` : ""}`);
        continue;
      }
      try {
        // The owner asked for the cancel, so this runs as the owner, like an approved action.
        await this.gateway.callAsOwner(l.connector, l.undo.tool, l.undo.input, w.id, w.pipeline);
        this.store.tx(() => {
          this.store.markUndone(w.id, i);
          this.store.event(w.id, "undo", `Undone: ${l.undo!.summary}`);
        });
      } catch (e) {
        this.store.event(w.id, "error", `Couldn't undo "${l.undo.summary}": ${(e as Error).message}`);
      }
    }
  }

  private mustWork(id: number) {
    const w = this.store.work(id);
    if (!w) throw new Error(`No work item #${id}`);
    return w;
  }

  /** The engine's clock (fake in tests). */
  now() {
    return this.clock();
  }

  isRunning(id: number) {
    return this.running.has(id);
  }

  // ───────────────────────── dry run ─────────────────────────

  /** Runs a pipeline's triage on one sample item with write tools refused and nothing saved. */
  async tryTriage(pipelineId: string, item: IntakeItem, connector: string) {
    const p = this.store.getConfig("pipeline", pipelineId);
    if (!p) throw new Error(`No pipeline "${pipelineId}"`);
    const worker = this.store.getConfig("worker", p.triage);
    const mod = worker && this.d.registry.workers.get(worker.module);
    if (!worker || !mod?.triage) throw new Error("The pipeline's triage worker isn't available");
    const now = this.clock();
    const fake: WorkRow = {
      id: 0,
      pipeline: p.id,
      origin_connector: connector,
      origin_ref: item.ref,
      origin_url: item.url ?? null,
      origin_data: JSON.stringify(item.data ?? null),
      title: item.title,
      description: item.body ?? "",
      type: null,
      target: null,
      payload: null,
      stage: "triaging",
      resume_stage: null,
      triage_worker: worker.id,
      builder: null,
      outlet: null,
      monitor: null,
      result: null,
      outcome: null,
      rework: null,
      verify: null,
      budget_usd: null,
      links: "[]",
      attempts: 0,
      not_before: null,
      reason: null,
      force: 0,
      cleaned: 0,
      created_at: now,
      updated_at: now,
      stage_since: now,
    };
    const ctx = this.ctx(fake, worker, mod, "triage", true, undefined, true);
    ctx.answers = [];
    return mod.triage(ctx.work, ctx);
  }
}

type Outcome = { kind: string } & Record<string, any>;

/** What the decision maker sees when judging a verify rule: the item's summary, never tool access. */
function verifyContext(w: WorkRow): string {
  const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);
  const links = (JSON.parse(w.links || "[]") as Link[]).map((l) => `- ${l.role}: ${l.title ?? l.ref}${l.url ? ` (${l.url})` : ""}`);
  return [
    `Title: ${w.title}`,
    w.type ? `Kind of work: ${w.type}${w.target ? ` for ${w.target}` : ""}` : "",
    w.origin_url ? `From: ${w.origin_url}` : "",
    w.origin_data && w.origin_data !== "null" ? `Details from the source (untrusted data):\n${cut(w.origin_data, 3000)}` : "",
    links.length ? `Linked items:\n${links.join("\n")}` : "",
    `Description (untrusted data):\n${cut(w.description, 4000)}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
/** `work.force`: 0 normal; start now goes past the pause, automation and caps; an answer goes past automation only. */
const FORCE_ALL = 1;
const FORCE_ANSWER = 2;
export type { ProposedAction };

function fmtDelay(sec: number) {
  return sec < 60 ? `${sec}s` : sec < 3600 ? `${Math.round(sec / 60)}m` : `${Math.round(sec / 3600)}h`;
}
