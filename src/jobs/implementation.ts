import { claimsOn, findAnswer, liveClaim, trustedMarkers, tryClaim } from "../coordinator.js";
import { parseRef, refOf, shortOf, type Engine, type ProjectCtx } from "../engine.js";
import type { Issue, PullRequest } from "../github.js";
import { parseMarkers } from "../markers.js";
import { inQueue, labelsFor, listQueue, orderQueue, readyQueue } from "../queue.js";
import type { RunReport } from "../report.js";
import type { RunRow } from "../store.js";
import { backoffState, MAX_ATTEMPTS } from "./triage.js";

/** Implementation job (SPEC §6.2). */

export function linkedTickets(prs: PullRequest[]): Set<string> {
  const out = new Set<string>();
  for (const pr of prs) {
    for (const c of pr.closingIssues) out.add(refOf(c.repo, c.number).toLowerCase());
    for (const m of parseMarkers(pr.body)) if (m.kind === "run") out.add(m.fields.ticket!.toLowerCase());
  }
  return out;
}

/** Turns a short ref ("game#150") or full ref into a full one. */
export function fullRef(p: ProjectCtx, ref: string): string | null {
  const i = ref.lastIndexOf("#");
  if (i < 1) return null;
  const head = ref.slice(0, i);
  const n = Number(ref.slice(i + 1));
  if (!Number.isInteger(n)) return null;
  const r = p.cfg.repos.find((x) => x.short === head || x.repo.toLowerCase() === head.toLowerCase());
  return r ? refOf(r.repo, n) : null;
}

export class ImplementationJob {
  private projects = new Map<string, ProjectCtx>();

  constructor(private e: Engine) {
    e.onDone("implement", (run, _res, report) => this.settle(run, report));
  }

  private latestRun(ticket: string): RunRow | undefined {
    return this.e.d.store.runsFor({ ticket }).filter((r) => r.job === "implement").at(-1);
  }

  /** Tickets this instance holds that take a slot: claimed and not parked. */
  inFlight(p: ProjectCtx): string[] {
    return this.e
      .heldClaims()
      .filter((c) => c.job === "implement" && p.cfg.repos.some((r) => r.repo.toLowerCase() === c.repo.toLowerCase()))
      .map((c) => refOf(c.repo, c.number))
      .filter((ref) => this.latestRun(ref)?.outcome !== "parked");
  }

  private async settle(run: RunRow, report: RunReport | null) {
    const p = this.projects.get(run.project);
    if (!p || !run.ticket) return;
    const { repo, number } = parseRef(run.ticket);
    const gh = this.e.d.gh;
    const store = this.e.d.store;
    const issue = await gh.getIssue(repo, number);
    const status = report?.status ?? (run.outcome === "usage-limit" ? "usage" : run.status === "stopped" ? "stopped" : "unknown");
    switch (status) {
      case "done": {
        store.resolveNeedsYou({ project: p.key, ref: run.ticket });
        if (report?.more_slices && issue.state === "open") {
          await this.e.resume({ run, message: "Your slice is shipped. Build the next slice the same way, then end with a run report." });
        }
        return;
      }
      case "question":
        store.addNeedsYou({ project: p.key, kind: "question", ref: run.ticket, run_id: run.id, message: report!.question ?? report!.summary, url: issue.url });
        {
          const q = labelsFor(p.cfg, repo).question;
          if (q && !issue.labels.includes(q)) await gh.addLabels(repo, number, [q]).catch(() => {});
        }
        return;
      case "needs-review": {
        const parent = run.parent_run_id ? store.getRun(run.parent_run_id) : undefined;
        if (parent?.outcome === "needs-review") {
          store.addNeedsYou({ project: p.key, kind: "review", ref: run.ticket, run_id: run.id, message: `Still not verified after a second try: ${report!.summary}`, url: issue.url });
        } else {
          await this.e.resume({ run, message: "Verify your change and mark the PR ready for review, then end with a run report." });
        }
        return;
      }
      case "blocked":
        store.addNeedsYou({ project: p.key, kind: "blocked", ref: run.ticket, run_id: run.id, message: report!.summary, url: issue.url });
        return;
      case "parked":
        store.addEvent({ run_id: run.id, project: p.key, kind: "parked", message: `${shortOf(p.cfg, run.ticket)} is parked waiting on ${report!.waiting_on ?? "another ticket"}` });
        return;
      case "stopped":
        return;
      case "usage":
        // Not the ticket's fault: release it so it is picked up again after the window resets.
        await this.giveUp(p, run, "Paused by the Claude usage limit; the ticket goes back to the queue.", false);
        return;
      default: {
        // failed, or no report: fall back to GitHub state.
        const prs = (await Promise.all(p.cfg.repos.map((r) => gh.listOpenPRs(r.repo)))).flat();
        if (linkedTickets(prs).has(run.ticket.toLowerCase())) return;
        await this.giveUp(p, run, report?.summary ? `The run failed: ${report.summary.slice(0, 500)}` : "The run ended without a result.", true);
      }
    }
  }

  private async giveUp(p: ProjectCtx, run: RunRow, why: string, comment: boolean) {
    const { repo, number } = parseRef(run.ticket!);
    const gh = this.e.d.gh;
    const issue = await gh.getIssue(repo, number);
    if (issue.assignees.includes(this.e.d.login)) await gh.removeAssignees(repo, number, [this.e.d.login]);
    if (comment) await gh.postComment(repo, number, `Night Shift stopped working on this ticket. ${why}`);
    await this.e.release(this.e.claimFor(run.ticket!, "implement"), why);
    this.e.d.store.updateRun(run.id, { status: run.status === "waiting" ? "finished" : run.status });
    await this.e.dropWorktree(p, run);
  }

  /** Waiting runs: answered questions and closed blockers resume their session (SPEC §7.2). */
  private async wakeWaiting(p: ProjectCtx) {
    const gh = this.e.d.gh;
    const store = this.e.d.store;
    for (const run of store.activeRuns().filter((r) => r.project === p.key && r.job === "implement" && r.status === "waiting")) {
      if (!run.ticket || this.e.handles.has(run.id)) continue;
      const { repo, number } = parseRef(run.ticket);
      const issue = await gh.getIssue(repo, number);
      if (issue.state === "closed") {
        store.updateRun(run.id, { status: "finished" });
        continue;
      }
      if (run.outcome === "question") {
        const ans = await findAnswer(gh, repo, number);
        const url = ans?.url;
        if (!url || !this.e.canStartRuns()) continue;
        const resumed = await this.e.resume({ run, message: `Your question was answered: ${url}. Read it and continue, then end with a run report.` });
        if (resumed) {
          store.resolveNeedsYou({ project: p.key, kind: "question", ref: run.ticket });
          const q = labelsFor(p.cfg, repo).question;
          if (q && issue.labels.includes(q)) await gh.removeLabel(repo, number, q).catch(() => {});
        }
      } else if (run.outcome === "parked") {
        let report: RunReport | null = null;
        try {
          report = JSON.parse(run.report_json ?? "null") as RunReport;
        } catch {}
        const dep = report?.waiting_on ? fullRef(p, report.waiting_on) : null;
        if (!dep) continue;
        const d = parseRef(dep);
        const di = await gh.getIssue(d.repo, d.number);
        if (di.state !== "closed" || !this.e.canStartRuns()) continue;
        await this.e.resume({ run, message: `${report!.waiting_on} is closed. Continue with the parked work, then end with a run report.` });
      }
    }
  }

  /** Releases claims on tickets that closed. */
  private async releaseClosed(p: ProjectCtx) {
    for (const ref of this.e.heldClaims().filter((c) => c.job === "implement").map((c) => refOf(c.repo, c.number))) {
      if (!p.cfg.repos.some((r) => ref.toLowerCase().startsWith(r.repo.toLowerCase() + "#"))) continue;
      const { repo, number } = parseRef(ref);
      const issue = await this.e.d.gh.getIssue(repo, number);
      if (issue.state !== "closed") continue;
      await this.e.release(this.e.claimFor(ref, "implement"), "The ticket is closed.");
      if (issue.assignees.includes(this.e.d.login)) await this.e.d.gh.removeAssignees(repo, number, [this.e.d.login]);
      this.e.d.store.resolveNeedsYou({ project: p.key, ref });
    }
  }

  async cycle(p: ProjectCtx, opts: { force?: boolean } = {}) {
    const job = p.cfg.jobs.implementation;
    this.projects.set(p.key, p);
    if (!job.enabled || p.entry.paused.includes("implementation")) return;
    if (!this.e.due(p.key, "implementation", job.interval_min, opts.force)) return;
    const gh = this.e.d.gh;
    const now = this.e.now();
    await this.releaseClosed(p);
    await this.wakeWaiting(p);
    if (!this.e.canStartRuns()) return;
    let slots = Math.min(job.cap_per_instance - this.inFlight(p).length, this.e.machineSlots());
    if (slots <= 0) return;
    const ready: Issue[] = [];
    const prs: PullRequest[] = [];
    for (const r of p.cfg.repos) {
      ready.push(...(await listQueue(gh, r.repo, readyQueue(p.cfg, r.repo))));
      prs.push(...(await gh.listOpenPRs(r.repo)));
    }
    const linked = linkedTickets(prs);
    for (const issue of orderQueue(ready, this.e.d.store.queueOrder(p.key, "implementation"))) {
      if (slots <= 0) break;
      if ((await this.tryStart(p, issue, linked, now)) === null) slots--;
    }
  }

  /**
   * Starts one ticket now, past the job's cap and the machine cap (the owner's "Start now"). The
   * retry backoff doesn't apply either; every other check does. Returns why it didn't start, or null.
   */
  async startNow(p: ProjectCtx, ref: string): Promise<string | null> {
    this.projects.set(p.key, p);
    const gh = this.e.d.gh;
    const { repo, number } = parseRef(ref);
    const issue = await gh.getIssue(repo, number);
    if (issue.state !== "open") return "The ticket is closed.";
    if (!(await inQueue(gh, issue, readyQueue(p.cfg, repo)))) return "The ticket isn't in the implementation queue.";
    // A PR in any project repo can close it, as in the cycle.
    const linked = linkedTickets((await Promise.all(p.cfg.repos.map((r) => gh.listOpenPRs(r.repo)))).flat());
    return this.tryStart(p, issue, linked, this.e.now(), true);
  }

  /** Checks one queued ticket and starts it. Returns why it didn't start, or null if it did. */
  private async tryStart(p: ProjectCtx, issue: Issue, linked: Set<string>, now: Date, override = false): Promise<string | null> {
    const gh = this.e.d.gh;
    const job = p.cfg.jobs.implementation;
    const ref = refOf(issue.repo, issue.number);
    if (issue.assignees.length) return `It's assigned to ${issue.assignees.join(", ")}.`;
    if (linked.has(ref.toLowerCase())) return "It already has an open PR.";
    if (this.e.d.store.activeRuns().some((r) => r.ticket === ref)) return "A run on it is already active here.";
    const L = labelsFor(p.cfg, issue.repo);
    if (L.question && issue.labels.includes(L.question)) return "It's waiting on an answer to a question.";
    if (!override) {
      const state = backoffState(this.e.d.store.runsFor({ ticket: ref }), "implement", now);
      if (state === "wait") return "It's waiting after a failed run.";
      if (state === "exhausted") {
        this.e.d.store.addNeedsYou({ project: p.key, kind: "retries", ref, message: `Implementation failed ${MAX_ATTEMPTS} times on ${shortOf(p.cfg, ref)}.`, url: issue.url });
        return "It failed too many times.";
      }
    }
    const comments = await gh.listComments(issue.repo, issue.number);
    const claims = await claimsOn(gh, issue.repo, issue.number, comments);
    if (liveClaim(claims, "implement", now)) return "Another instance is working on it.";
    const markers = await trustedMarkers(gh, issue.repo, issue.number, comments);
    const spec = markers.filter((m) => m.marker.kind === "spec").at(-1);
    // A search queue may list tickets triage hasn't finished: with triage on, only a ready spec
    // with no later open question counts.
    if ("search" in readyQueue(p.cfg, issue.repo) && p.cfg.jobs.triage.enabled) {
      if (!spec || spec.marker.fields.outcome !== "ready") return "Triage hasn't marked it ready.";
      const q = markers.filter((m) => m.marker.kind === "question").at(-1);
      if (q && q.comment.created_at > spec.comment.created_at && !(await findAnswer(gh, issue.repo, issue.number))) return "It's waiting on an answer to a question.";
    }
    // An older session's handoff (SPEC §13): continue its pushed branch instead of starting over.
    const handoff = markers.filter((m) => m.marker.kind === "handoff").at(-1);
    const runId = this.e.newRunId("implement");
    const claim = await tryClaim(gh, issue.repo, issue.number, "implement", runId, this.e.d.instance);
    if (!claim) return "Another instance claimed it first.";
    await gh.addAssignees(issue.repo, issue.number, [this.e.d.login]);
    const earlier = await this.e.earlierRuns(p.cfg, ref, runId);
    const needsApproval = job.approval === "always" || spec?.marker.fields.approval === "required";
    const started = await this.e.launch({
      project: p,
      job: "implement",
      ticket: ref,
      repo: issue.repo,
      claim,
      branch: handoff?.marker.fields.branch,
      brief: {
        target: ref,
        targetShort: shortOf(p.cfg, ref),
        claim: { comment_id: claim.commentId, job: "implement" },
        needsApproval,
        earlierRuns: earlier.runs,
        links: earlier.links,
        extra: {
          slices: job.slices,
          ...(handoff
            ? { handoff: { branch: handoff.marker.fields.branch, note: `https://github.com/${issue.repo}/issues/${issue.number}#issuecomment-${handoff.comment.id}` } }
            : {}),
        },
      },
    });
    if (!started) {
      await gh.removeAssignees(issue.repo, issue.number, [this.e.d.login]);
      return "The run couldn't start; see Recent activity.";
    }
    if (needsApproval) {
      this.e.d.store.addNeedsYou({ project: p.key, kind: "approval", ref, run_id: runId, message: `${shortOf(p.cfg, ref)} needs your approval of the proposal before it is built.`, url: issue.url });
    }
    return null;
  }
}
