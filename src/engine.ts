import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AppSettings, ProjectEntry } from "./appSettings.js";
import { buildBrief, type BriefInput, type EarlierRun } from "./brief.js";
import { releaseClaim, renewClaim, type HeldClaim } from "./coordinator.js";
import type { GitHub } from "./github.js";
import { parseMarkers } from "./markers.js";
import { defaultRepo, type ProjectConfig } from "./projectConfig.js";
import { paths } from "./paths.js";
import { parseReport, type RunReport } from "./report.js";
import type { RunHandle, RunResult, Runner, RunnerJob } from "./runner.js";
import type { JobName, RunRow, Store } from "./store.js";
import {
  addWorktree,
  appendNotice,
  NOTICES_FILE,
  pullShared,
  removeSession,
  removeWorktree,
  repoDirName,
  sessionOf,
  screenshotsDirFor,
  sharedCheckout,
  type SessionCleanup,
} from "./worktrees.js";

/**
 * The job engine: per-project, per-job cycles on their own intervals, run launching, and what to do
 * when a run ends. Job rules live in jobs/*.ts; this file is the shared machinery.
 */

export interface ProjectCtx {
  key: string;
  entry: ProjectEntry;
  cfg: ProjectConfig;
  defaultBranch: string;
}

export interface EngineDeps {
  store: Store;
  gh: GitHub;
  runner: Runner;
  settings: () => AppSettings;
  instance: string;
  login: string;
  log: (msg: string) => void;
  now?: () => Date;
  /** Worktree operations (tests swap in fakes). */
  worktrees?: { add: typeof addWorktree; remove: typeof removeWorktree; removeSession?: typeof removeSession; pull?: typeof pullShared };
}

export interface LaunchOpts {
  project: ProjectCtx;
  job: RunnerJob;
  /** "owner/name#N" */
  ticket?: string;
  pr?: string;
  /** Repo whose checkout the worktree comes from. */
  repo: string;
  claim?: HeldClaim;
  /** Check out this PR branch instead of a detached default-branch worktree. */
  branch?: string;
  /** No worktree at all (release-note runs). */
  noWorktree?: boolean;
  brief: Omit<BriefInput, "runId" | "instance" | "config" | "job">;
  model?: string;
  maxTurns?: number;
  timeoutMin?: number;
  parentRunId?: string;
}

export interface ResumeOpts {
  run: RunRow;
  message: string;
  /** Use this run id (when a claim was posted for it first). */
  runId?: string;
  /** The PR this resumed run works on, if different from the original run's. */
  pr?: string;
}

export type DoneHandler = (run: RunRow, result: RunResult, report: RunReport | null) => Promise<void>;

const CLAIMS_META = "held_claims";

export function refOf(repo: string, n: number) {
  return `${repo}#${n}`;
}

export function parseRef(ref: string): { repo: string; number: number } {
  const i = ref.lastIndexOf("#");
  return { repo: ref.slice(0, i), number: Number(ref.slice(i + 1)) };
}

export function shortOf(cfg: ProjectConfig, ref: string) {
  const { repo, number } = parseRef(ref);
  const r = cfg.repos.find((x) => x.repo.toLowerCase() === repo.toLowerCase());
  return `${r?.short ?? repo}#${number}`;
}

export class Engine {
  readonly handles = new Map<string, RunHandle>();
  /** Loaded projects by key, for resuming runs outside a job cycle. */
  readonly projectsByKey = new Map<string, ProjectCtx>();
  private handlers = new Map<string, DoneHandler>();
  private lastCycle = new Map<string, number>();
  usagePausedUntil: Date | null = null;
  signInProblem: string | null = null;
  constructor(readonly d: EngineDeps) {}

  now() {
    return this.d.now ? this.d.now() : new Date();
  }

  /** Registers the job's handler for runs ending. Keyed by job name. */
  onDone(job: RunnerJob, h: DoneHandler) {
    this.handlers.set(job, h);
  }

  // ----- held claims (persisted so a restart keeps renewing and releasing them) -----

  heldClaims(): HeldClaim[] {
    try {
      return JSON.parse(this.d.store.getMeta(CLAIMS_META) ?? "[]") as HeldClaim[];
    } catch {
      return [];
    }
  }

  private saveClaims(list: HeldClaim[]) {
    this.d.store.setMeta(CLAIMS_META, JSON.stringify(list));
  }

  holdClaim(c: HeldClaim & { renewedAt?: string }) {
    const list = this.heldClaims().filter((x) => x.commentId !== c.commentId);
    list.push({ ...c, renewedAt: this.now().toISOString() } as HeldClaim);
    this.saveClaims(list);
  }

  claimFor(ref: string, job?: string): HeldClaim | undefined {
    const { repo, number } = parseRef(ref);
    return this.heldClaims().find(
      (c) => c.repo.toLowerCase() === repo.toLowerCase() && c.number === number && (!job || c.job === job),
    );
  }

  async release(c: HeldClaim | undefined, why = "") {
    if (!c) return;
    try {
      await releaseClaim(this.d.gh, c, why);
    } catch (e) {
      this.d.log(`could not release claim on ${c.repo}#${c.number}: ${(e as Error).message}`);
    }
    this.saveClaims(this.heldClaims().filter((x) => x.commentId !== c.commentId));
  }

  /** Renews long claims (implement, resolve) about hourly so they outlive their 2 h lifetime. */
  async renewClaims() {
    const list = this.heldClaims() as (HeldClaim & { renewedAt?: string })[];
    let changed = false;
    for (const c of list) {
      if (c.job === "merge" || c.job === "triage") continue;
      const last = Date.parse(c.renewedAt ?? "1970-01-01");
      if (this.now().getTime() - last < 50 * 60_000) continue;
      try {
        await renewClaim(this.d.gh, c, this.now());
        c.renewedAt = this.now().toISOString();
        changed = true;
      } catch (e) {
        this.d.log(`could not renew claim on ${c.repo}#${c.number}: ${(e as Error).message}`);
      }
    }
    if (changed) this.saveClaims(list);
  }

  // ----- caps and pacing -----

  activeCount(job?: JobName, project?: string): number {
    return this.d.store
      .activeRuns()
      .filter((r) => r.status === "running" && (!job || r.job === job) && (!project || r.project === project)).length;
  }

  machineSlots(): number {
    return Math.max(0, this.d.settings().provider.machine_cap - this.handles.size);
  }

  canStartRuns(): boolean {
    if (this.signInProblem) return false;
    if (this.usagePausedUntil && this.now() < this.usagePausedUntil) return false;
    this.usagePausedUntil = null;
    return true;
  }

  /** True when the job's interval has passed since its last cycle (or `force`). */
  due(project: string, job: string, intervalMin: number, force = false): boolean {
    const key = `${project}|${job}`;
    const last = this.lastCycle.get(key) ?? 0;
    const t = this.now().getTime();
    if (!force && t - last < intervalMin * 60_000) return false;
    this.lastCycle.set(key, t);
    return true;
  }

  // ----- earlier-run context (SPEC §7.3) -----

  async earlierRuns(cfg: ProjectConfig, ticket: string, currentRun?: string): Promise<{ runs: EarlierRun[]; links: { kind: string; url: string }[] }> {
    const runs: EarlierRun[] = this.d.store.runsFor({ ticket }).map((r) => {
      let learned: string | undefined;
      try {
        learned = r.report_json ? (JSON.parse(r.report_json) as RunReport).learned : undefined;
      } catch {}
      return {
        run: r.id,
        job: r.job,
        outcome: r.outcome ?? r.status,
        date: r.started_at,
        instance: r.instance,
        ...(learned ? { learned } : {}),
        ...(r.transcript_path && fs.existsSync(r.transcript_path) ? { transcript: r.transcript_path } : {}),
      };
    });
    const links: { kind: string; url: string }[] = [];
    const { repo, number } = parseRef(ticket);
    try {
      const comments = await this.d.gh.listComments(repo, number);
      const seen = new Set(runs.map((r) => r.run));
      if (currentRun) seen.add(currentRun);
      for (const c of comments) {
        for (const m of parseMarkers(c.body)) {
          if (m.kind === "spec" || m.kind === "proposal" || m.kind === "question") {
            links.push({ kind: m.kind, url: `https://github.com/${repo}/issues/${number}#issuecomment-${c.id}` });
          }
          if (m.kind === "claim" && !seen.has(m.fields.run!)) {
            seen.add(m.fields.run!);
            runs.push({ run: m.fields.run!, job: m.fields.job!, outcome: "other instance", date: c.created_at, instance: m.fields.instance });
          }
        }
      }
    } catch (e) {
      this.d.log(`earlier runs for ${ticket}: ${(e as Error).message}`);
    }
    void cfg;
    return { runs: runs.slice(-10), links: links.slice(-10) };
  }

  // ----- launching -----

  newRunId(job: string) {
    const t = this.now().toISOString().replace(/[-:]/g, "").replace(/\..*/, "");
    return `${job}-${t}-${crypto.randomBytes(3).toString("hex")}`;
  }

  /** Starts a fresh run. Returns the run id, or null if it could not start (the error is logged). */
  async launch(o: LaunchOpts): Promise<string | null> {
    const runId = o.claim?.runId ?? this.newRunId(o.job);
    const sessionId = crypto.randomUUID();
    const transcript = path.join(paths.transcripts(), `${runId}.jsonl`);
    const base: RunRow = {
      id: runId,
      project: o.project.key,
      job: o.job,
      ticket: o.ticket ?? null,
      pr: o.pr ?? null,
      instance: this.d.instance,
      provider_session_id: sessionId,
      worktree: null,
      branch: o.branch ?? null,
      status: "queued",
      outcome: null,
      report_json: null,
      started_at: this.now().toISOString(),
      ended_at: null,
      turns: 0,
      transcript_path: transcript,
      parent_run_id: o.parentRunId ?? null,
    };
    this.d.store.insertRun(base);
    if (o.claim) this.holdClaim(o.claim);
    this.projectsByKey.set(o.project.key, o.project);
    if (!o.noWorktree) {
      // Repos the run doesn't change are read from the shared checkouts: bring them up to date.
      for (const r of o.project.cfg.repos) {
        await this.syncShared(o.project, r.repo, `before ${runId}`).catch((e) => this.d.log(`syncing ${r.repo}: ${(e as Error).message}`));
      }
    }
    let cwd: string;
    try {
      if (o.noWorktree) {
        cwd = path.join(paths.worktrees(), "_scratch", runId);
        fs.mkdirSync(cwd, { recursive: true });
      } else {
        const checkout = sharedCheckout(o.project.cfg, o.project.entry, o.repo);
        const db = await this.defaultBranchOf(o.project, o.repo);
        const wt = await (this.d.worktrees?.add ?? addWorktree)({ checkout, project: o.project.key, runId, repo: o.repo, defaultBranch: db, branch: o.branch });
        cwd = wt.path;
      }
    } catch (e) {
      const msg = (e as Error).message;
      this.d.store.updateRun(runId, { status: "failed", outcome: `worktree: ${msg}`.slice(0, 500), ended_at: this.now().toISOString() });
      this.d.store.addEvent({ run_id: runId, project: o.project.key, kind: "run-failed", message: `Could not create worktree: ${msg}` });
      await this.release(o.claim, "The run could not start.");
      return null;
    }
    const session = this.sessionInfo(o.project, cwd);
    const prompt = buildBrief({ ...o.brief, runId, instance: this.d.instance, config: o.project.cfg, job: o.job, session: session?.brief });
    this.d.store.updateRun(runId, { worktree: cwd, status: "running" });
    this.d.store.addEvent({ run_id: runId, project: o.project.key, kind: "run-started", message: `${o.job} ${o.brief.targetShort} started` });
    const h = this.d.runner.start({
      runId,
      job: o.job,
      cwd,
      prompt,
      sessionId,
      model: o.model,
      maxTurns: o.maxTurns ?? 200,
      timeoutMin: o.timeoutMin ?? 180,
      transcriptPath: transcript,
      plugins: o.project.cfg.plugins,
      name: `${o.brief.targetShort}: ${o.job}`,
      env: session?.env,
      addDirs: session?.addDirs,
    });
    this.track(runId, h);
    return runId;
  }

  /** Resumes a finished or waiting run's session with a message, as a new run record. */
  async resume(o: ResumeOpts): Promise<string | null> {
    const prev = o.run;
    if (!prev.provider_session_id || !prev.worktree || !fs.existsSync(prev.worktree)) return null;
    if (this.handles.has(prev.id)) return null;
    const p = this.projectsByKey.get(prev.project);
    const session = p ? this.sessionInfo(p, prev.worktree) : null;
    let message = o.message;
    const notices = session ? path.join(session.dir, NOTICES_FILE) : null;
    if (notices && fs.existsSync(notices) && (!prev.ended_at || fs.statSync(notices).mtime.toISOString() > prev.ended_at)) {
      message += `\n\nThe shared checkouts moved while you waited; read ${notices} before you continue.`;
    }
    const runId = o.runId ?? this.newRunId(prev.job);
    const transcript = path.join(paths.transcripts(), `${runId}.jsonl`);
    this.d.store.insertRun({
      ...prev,
      pr: o.pr ?? prev.pr,
      id: runId,
      status: "running",
      outcome: null,
      report_json: null,
      started_at: this.now().toISOString(),
      ended_at: null,
      turns: 0,
      transcript_path: transcript,
      parent_run_id: prev.id,
      instance: this.d.instance,
    });
    if (prev.status === "waiting") this.d.store.updateRun(prev.id, { status: "finished" });
    this.d.store.addEvent({ run_id: runId, project: prev.project, kind: "run-resumed", message: `Resumed ${prev.job} ${prev.ticket ?? prev.pr ?? ""}` });
    const h = this.d.runner.start({
      runId,
      job: prev.job as RunnerJob,
      cwd: prev.worktree,
      prompt: message,
      sessionId: prev.provider_session_id,
      resume: true,
      maxTurns: 200,
      timeoutMin: 180,
      transcriptPath: transcript,
      plugins: [],
      env: session?.env,
      addDirs: session?.addDirs,
    });
    this.track(runId, h);
    return runId;
  }

  private track(runId: string, h: RunHandle) {
    this.handles.set(runId, h);
    h.events.on("event", (ev: { type: string; num_turns?: number }) => {
      if (ev.type === "assistant") {
        const r = this.d.store.getRun(runId);
        if (r) this.d.store.updateRun(runId, { turns: r.turns + 1 });
      }
    });
    void h.done.then((res) => this.finish(runId, res)).catch((e) => this.d.log(`finishing ${runId}: ${(e as Error).message}`));
  }

  private async finish(runId: string, res: RunResult) {
    this.handles.delete(runId);
    const run = this.d.store.getRun(runId)!;
    const report = parseReport(res.finalText);
    let status: RunRow["status"] = "finished";
    let outcome: string = report?.status ?? (res.isError ? "error" : "no-report");
    if (res.stopped) (status = "stopped"), (outcome = "stopped");
    else if (res.pluginError) (status = "failed"), (outcome = res.pluginError);
    else if (res.timedOut) (status = "failed"), (outcome = "timed out");
    else if (res.usageLimited) {
      status = "failed";
      outcome = "usage-limit";
      this.usagePausedUntil = res.usageLimited.resetsAt ?? new Date(this.now().getTime() + 30 * 60_000);
      this.d.store.addNeedsYou({
        project: run.project,
        kind: "usage",
        ref: "claude",
        message: `Claude usage limit reached. New runs wait until ${this.usagePausedUntil.toLocaleString()}.`,
      });
    } else if (report && ["question", "blocked", "needs-review", "parked"].includes(report.status)) status = "waiting";
    else if (!report && (res.exitCode !== 0 || res.isError)) status = "failed";
    else if (report?.status === "failed") status = "failed";
    this.d.store.updateRun(runId, {
      status,
      outcome: outcome.slice(0, 500),
      report_json: report ? JSON.stringify(report) : null,
      ended_at: this.now().toISOString(),
      turns: res.turns || run.turns,
    });
    this.d.store.addEvent({
      run_id: runId,
      project: run.project,
      kind: "run-ended",
      message: `${run.job} ${run.ticket ?? run.pr ?? ""} ended: ${outcome}${report?.summary ? ` (${report.summary.slice(0, 160)})` : ""}`,
    });
    const h = this.handlers.get(run.job as RunnerJob);
    if (h) {
      try {
        await h(this.d.store.getRun(runId)!, res, report);
      } catch (e) {
        this.d.log(`handler for ${runId}: ${(e as Error).message}`);
      }
    }
  }

  async stop(runId: string) {
    await this.d.runner.stop(runId);
  }

  /**
   * Removes a run's session: every worktree in its session folder, each only if clean. Returns what
   * was found so callers can delete merged branches. Old single-worktree runs are removed alone.
   */
  async dropSession(p: ProjectCtx, run: RunRow): Promise<SessionCleanup> {
    if (!run.worktree) return { removed: true, worktrees: [] };
    if (run.worktree.includes(`${path.sep}_scratch${path.sep}`)) {
      fs.rmSync(run.worktree, { recursive: true, force: true });
      return { removed: true, worktrees: [] };
    }
    const dir = sessionOf(run.worktree);
    if (dir) {
      const r = await (this.d.worktrees?.removeSession ?? removeSession)(dir);
      for (const w of r.worktrees.filter((x) => !x.removed)) this.d.log(`kept worktree ${w.dir}: ${w.why}`);
      return r;
    }
    const repo = run.ticket ? parseRef(run.ticket).repo : run.pr ? parseRef(run.pr).repo : p.key;
    let checkout = p.entry.checkout;
    try {
      checkout = sharedCheckout(p.cfg, p.entry, repo);
    } catch {}
    const r = await (this.d.worktrees?.remove ?? removeWorktree)(checkout, run.worktree);
    if (!r.removed) this.d.log(`kept worktree ${run.worktree}: ${r.why}`);
    return { removed: r.removed, worktrees: [{ dir: run.worktree, checkout, branch: null, removed: r.removed, why: r.why }] };
  }

  async dropWorktree(p: ProjectCtx, run: RunRow): Promise<boolean> {
    return (await this.dropSession(p, run)).removed;
  }

  async defaultBranchOf(p: ProjectCtx, repo: string): Promise<string> {
    return repo.toLowerCase() === p.key.toLowerCase() ? p.defaultBranch : (await this.d.gh.repo(repo)).default_branch;
  }

  /**
   * What a run in `worktree` needs to know about its session: the folder, each repo's checkout
   * (its worktree there if the run made one, else the shared checkout), and the env the project's
   * tools read those paths from. Null for scratch and pre-session runs.
   */
  sessionInfo(p: ProjectCtx, worktree: string) {
    const dir = sessionOf(worktree);
    if (!dir) return null;
    const env: Record<string, string> = { NIGHTSHIFT_SESSION_DIR: dir };
    const repos = p.cfg.repos.map((r) => {
      const shared = sharedCheckout(p.cfg, p.entry, r.repo);
      const own = path.join(dir, repoDirName(r.repo));
      const wt = fs.existsSync(own) ? own : null;
      for (const name of r.path_env) env[name] = wt ?? shared;
      return { repo: r.repo, short: r.short, shared_checkout: shared, worktree: wt, worktree_path: own, path_env: r.path_env };
    });
    const screenshots = screenshotsDirFor(worktree)!;
    fs.mkdirSync(screenshots, { recursive: true });
    return {
      dir,
      env,
      addDirs: [dir, ...new Set(repos.map((r) => r.shared_checkout)), screenshots],
      brief: { dir, notices: path.join(dir, NOTICES_FILE), screenshots, repos },
    };
  }

  /**
   * Fast-forwards a repo's shared checkout (SPEC §6.4). A checkout that is dirty, off its default
   * branch or diverged is left alone and goes on Needs you. When it moves, every live session of
   * the project gets a line in its notices file.
   */
  async syncShared(p: ProjectCtx, repo: string, why: string): Promise<void> {
    let checkout: string;
    try {
      checkout = sharedCheckout(p.cfg, p.entry, repo);
    } catch {
      return;
    }
    const db = await this.defaultBranchOf(p, repo);
    const r = await (this.d.worktrees?.pull ?? pullShared)(checkout, db);
    const ref = `checkout:${repo}`;
    if (!r.ok) {
      this.d.store.addNeedsYou({ project: p.key, kind: "checkout", ref, message: `${r.why}. Runs read this checkout; fast-forward it to origin/${db} by hand.` });
      return;
    }
    this.d.store.resolveNeedsYou({ project: p.key, ref, kind: "checkout" });
    if (!r.moved) return;
    const short = p.cfg.repos.find((x) => x.repo.toLowerCase() === repo.toLowerCase())?.short ?? repo;
    const line = `${this.now().toISOString()} ${short}: the shared checkout ${checkout} moved ${r.from!.slice(0, 7)}..${r.to!.slice(0, 7)} (${why}).`;
    for (const run of this.d.store.activeRuns().filter((x) => x.project === p.key && x.worktree)) {
      const dir = sessionOf(run.worktree!);
      if (dir) appendNotice(dir, line);
    }
    this.d.store.addEvent({ project: p.key, kind: "checkout-pulled", message: line });
  }

  primaryRepo(cfg: ProjectConfig) {
    return defaultRepo(cfg).repo;
  }
}
