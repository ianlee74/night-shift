import { loadAppSettings, saveAppSettings, type AppSettings } from "./appSettings.js";
import { claimsOn, liveClaim } from "./coordinator.js";
import { Engine, parseRef, refOf, type ProjectCtx } from "./engine.js";
import { runClaude } from "./exec.js";
import type { GitHub } from "./github.js";
import { ImplementationJob } from "./jobs/implementation.js";
import { PullRequestsJob } from "./jobs/pullRequests.js";
import { TriageJob } from "./jobs/triage.js";
import { loadProject } from "./projects.js";
import type { Runner } from "./runner.js";
import type { Store } from "./store.js";

/**
 * The scheduler: one tick a minute (with jitter) runs each project's due job cycles. Each job keeps
 * its own interval from the project config. Projects only run jobs when `automation` is on for them
 * on this machine, so adding a project never writes to GitHub by surprise.
 */

export type JobKey = "triage" | "implementation" | "pull_requests";

export interface NightShiftDeps {
  store: Store;
  gh: GitHub;
  runner: Runner;
  instance: string;
  login: string;
  log: (msg: string) => void;
  /** Skips the `claude auth status` check (tests). */
  skipAuthCheck?: boolean;
}

export class NightShift {
  readonly engine: Engine;
  readonly triage: TriageJob;
  readonly implementation: ImplementationJob;
  readonly pullRequests: PullRequestsJob;
  private settings: AppSettings;
  private timer: NodeJS.Timeout | undefined;
  private ticking: Promise<void> | null = null;
  private loggedBlock = false;
  /** Ticks and "Start now" run one at a time, so both can't launch the same ticket. */
  private chain: Promise<unknown> = Promise.resolve();
  private lastAuthCheck = 0;
  readonly projectErrors = new Map<string, string>();
  readonly projects = new Map<string, ProjectCtx>();

  constructor(readonly d: NightShiftDeps) {
    this.settings = loadAppSettings();
    this.engine = new Engine({ ...d, settings: () => this.settings });
    this.triage = new TriageJob(this.engine);
    this.implementation = new ImplementationJob(this.engine);
    this.pullRequests = new PullRequestsJob(this.engine);
  }

  reloadSettings() {
    this.settings = loadAppSettings();
    return this.settings;
  }

  updateSettings(fn: (s: AppSettings) => void) {
    const s = loadAppSettings();
    fn(s);
    saveAppSettings(s);
    this.settings = loadAppSettings();
    return this.settings;
  }

  start(intervalMs = 60_000) {
    const loop = () => {
      const jitter = Math.floor(Math.random() * 15_000);
      this.timer = setTimeout(() => void this.tick().finally(loop), intervalMs + jitter);
    };
    void this.recover().then(() => this.tick()).finally(loop);
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
  }

  private async checkAuth() {
    if (this.d.skipAuthCheck) return;
    if (Date.now() - this.lastAuthCheck < 5 * 60_000) return;
    this.lastAuthCheck = Date.now();
    if (this.settings.provider.auth === "api_key") {
      // The key comes from the daemon's environment only; the app never stores it.
      const ok = !!process.env.ANTHROPIC_API_KEY;
      this.engine.signInProblem = ok ? null : "API-key sign-in is on, but ANTHROPIC_API_KEY is not set in the daemon's environment.";
      if (!ok) this.d.store.addNeedsYou({ project: "*", kind: "signin", ref: "claude", message: this.engine.signInProblem! });
      else this.d.store.resolveNeedsYou({ project: "*", kind: "signin", ref: "claude" });
      return;
    }
    const r = await runClaude(["auth", "status", "--json"], { timeoutMs: 30_000 });
    let ok = false;
    try {
      ok = !!(JSON.parse(r.stdout) as { loggedIn?: boolean }).loggedIn;
    } catch {}
    this.engine.signInProblem = ok ? null : "Claude is not signed in. Run `claude` and sign in.";
    if (!ok) this.d.store.addNeedsYou({ project: "*", kind: "signin", ref: "claude", message: this.engine.signInProblem! });
    else this.d.store.resolveNeedsYou({ project: "*", kind: "signin", ref: "claude" });
  }

  async loadProjects(): Promise<ProjectCtx[]> {
    const out: ProjectCtx[] = [];
    for (const entry of this.settings.projects) {
      if (!entry.enabled) continue;
      try {
        const lp = await loadProject(entry, this.d.gh);
        if (!lp.ok) {
          this.projectErrors.set(entry.repo, lp.errors.join("; "));
          continue;
        }
        const info = await this.d.gh.repo(entry.repo);
        const ctx: ProjectCtx = { key: entry.repo, entry, cfg: lp.config, defaultBranch: info.default_branch };
        this.projects.set(entry.repo, ctx);
        this.engine.projectsByKey.set(entry.repo, ctx);
        this.projectErrors.delete(entry.repo);
        out.push(ctx);
      } catch (e) {
        this.projectErrors.set(entry.repo, (e as Error).message);
      }
    }
    return out;
  }

  /** One scheduler pass. `force` runs every job now regardless of its interval. */
  tick(opts: { force?: boolean; project?: string; job?: JobKey } = {}): Promise<void> {
    this.ticking ??= this.serial(async () => {
      {
        this.reloadSettings();
        // While GitHub has us rate-limited, every call would fail fast; wait for it to lift.
        const blocked = this.d.gh.blockedUntil?.();
        if (blocked && !this.loggedBlock) {
          this.loggedBlock = true;
          this.d.store.addEvent({ kind: "error", message: `GitHub rate limit: jobs wait until ${blocked.toLocaleTimeString()}` });
        }
        if (blocked) return;
        this.loggedBlock = false;
        await this.checkAuth();
        await this.engine.renewClaims();
        for (const p of await this.loadProjects()) {
          if (opts.project && p.key !== opts.project) continue;
          if (!p.entry.automation) continue;
          const jobs: [JobKey, (pp: ProjectCtx, o: { force?: boolean }) => Promise<void>][] = [
            ["pull_requests", (pp, o) => this.pullRequests.cycle(pp, o)],
            ["triage", (pp, o) => this.triage.cycle(pp, o)],
            ["implementation", (pp, o) => this.implementation.cycle(pp, o)],
          ];
          for (const [key, fn] of jobs) {
            if (opts.job && key !== opts.job) continue;
            try {
              await fn(p, { force: opts.force });
            } catch (e) {
              const msg = `${key} cycle on ${p.key} failed: ${(e as Error).message}`;
              this.d.log(msg);
              this.d.store.addEvent({ project: p.key, kind: "error", message: msg.slice(0, 500) });
            }
          }
        }
      }
    }).finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.chain.then(fn, fn);
    this.chain = r.catch(() => {});
    return r;
  }

  /**
   * The owner's "Start now": starts one queued ticket past the job's cap and the machine cap.
   * Needs automation on for the project here and the job on in the config; a pause here doesn't
   * stop it. Returns the reason when it can't start.
   */
  startNow(project: string, job: "triage" | "implementation", ref: string): Promise<{ ok: true } | { error: string }> {
    return this.serial(async () => {
      this.reloadSettings();
      const entry = this.settings.projects.find((p) => p.repo.toLowerCase() === project.toLowerCase());
      if (!entry) return { error: "No such project on this machine." };
      if (!entry.automation) return { error: "Automation is off for this project on this machine. Turn it on in Project settings to start work." };
      const p = (await this.loadProjects()).find((x) => x.key === entry.repo);
      if (!p) return { error: this.projectErrors.get(entry.repo) ?? "The project isn't loaded." };
      if (!p.cfg.jobs[job].enabled) return { error: `The ${job} job is off for everyone in the project config.` };
      if (!this.engine.canStartRuns()) {
        return { error: this.engine.signInProblem ?? `Paused by the Claude usage limit until ${this.engine.usagePausedUntil?.toLocaleTimeString()}.` };
      }
      const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(ref);
      const repo = m && p.cfg.repos.find((r) => r.repo.toLowerCase() === m[1]!.toLowerCase());
      if (!repo) return { error: "That isn't a ticket in this project's repos." };
      const full = refOf(repo.repo, Number(m![2]));
      const why = job === "triage" ? await this.triage.startNow(p, full) : await this.implementation.startNow(p, full);
      if (why) return { error: why };
      this.d.store.addEvent({ project: p.key, kind: "start-now", message: `Started ${job} on ${full} now, past the cap` });
      return { ok: true as const };
    });
  }

  /**
   * SPEC §7.4: interrupted runs whose claim is still live and whose session can resume are resumed
   * with a nudge; otherwise their claim is released and the ticket returns to its queue.
   */
  async recover() {
    const store = this.d.store;
    const interrupted = store.listRuns({ status: "interrupted", limit: 200 }).rows.filter((r) => !r.outcome);
    if (!interrupted.length) return;
    await this.loadProjects();
    for (const run of interrupted) {
      store.updateRun(run.id, { outcome: "interrupted" });
      const ref = run.ticket ?? run.pr;
      if (!ref) continue;
      const held = this.engine.heldClaims().find((c) => c.runId === run.id);
      let live = false;
      if (held) {
        try {
          const { repo, number } = parseRef(`${held.repo}#${held.number}`);
          const claims = await claimsOn(this.d.gh, repo, number);
          live = liveClaim(claims, held.job)?.commentId === held.commentId;
        } catch {}
      }
      const p = this.projects.get(run.project);
      if (live && p && p.entry.automation) {
        const resumed = await this.engine.resume({ run, message: "You were interrupted (the app restarted). Check the state of your work and continue, then end with a run report." });
        if (resumed) {
          // The claim now belongs to the resumed run.
          this.engine.holdClaim({ ...held!, runId: resumed });
          continue;
        }
      }
      if (held) {
        await this.engine.release(held, "The run was interrupted.");
        if (run.ticket && run.job !== "resolve") {
          try {
            const { repo, number } = parseRef(run.ticket);
            const issue = await this.d.gh.getIssue(repo, number);
            if (issue.assignees.includes(this.d.login)) await this.d.gh.removeAssignees(repo, number, [this.d.login]);
          } catch {}
        }
      }
    }
  }
}
