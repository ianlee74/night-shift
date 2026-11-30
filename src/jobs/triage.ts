import { claimsOn, CLAIM_LIFETIME_MS, findAnswer, liveClaim, trustedMarkers, tryClaim } from "../coordinator.js";
import { parseRef } from "../engine.js";
import { refOf, shortOf, type Engine, type ProjectCtx } from "../engine.js";
import type { Comment, Issue } from "../github.js";
import type { Claim } from "../markers.js";
import { inQueue, labelsFor, listQueue, orderQueue, triageQueue } from "../queue.js";
import type { RunRow } from "../store.js";

/** Triage job (SPEC §6.1). */

export const RETRY_BACKOFF_MS = 30 * 60_000;
export const MAX_ATTEMPTS = 3;

/** Local triage attempts on a ticket that ended without triaging it. */
export function failedAttempts(runs: RunRow[], job: string): RunRow[] {
  return runs.filter(
    (r) =>
      r.job === job &&
      ["finished", "failed", "interrupted", "stopped"].includes(r.status) &&
      r.outcome !== "usage-limit" &&
      r.outcome !== "done" &&
      r.outcome !== "question" &&
      r.outcome !== "stopped",
  );
}

export function backoffState(runs: RunRow[], job: string, now: Date): "ok" | "wait" | "exhausted" {
  const failed = failedAttempts(runs, job);
  if (failed.length >= MAX_ATTEMPTS) return "exhausted";
  const last = failed.at(-1);
  if (last?.ended_at && now.getTime() - Date.parse(last.ended_at) < RETRY_BACKOFF_MS) return "wait";
  return "ok";
}

export class TriageJob {
  constructor(private e: Engine) {
    e.onDone("triage", async (run, _res, report) => {
      const p = this.projects.get(run.project);
      const claim = this.e.claimFor(run.ticket!, "triage");
      if (p) {
        const { repo, number } = parseRef(run.ticket!);
        const L = labelsFor(p.cfg, repo);
        try {
          const issue = await this.e.d.gh.getIssue(repo, number);
          // Remove only the assignment the app made.
          if (issue.assignees.includes(this.e.d.login)) await this.e.d.gh.removeAssignees(repo, number, [this.e.d.login]);
          if (report?.status === "question") {
            if (L.question && issue.state === "open" && !issue.labels.includes(L.question)) {
              await this.e.d.gh.addLabels(repo, number, [L.question]).catch(() => {});
            }
            if (L.needs_triage && issue.labels.includes(L.needs_triage)) await this.e.d.gh.removeLabel(repo, number, L.needs_triage);
            this.e.d.store.addNeedsYou({
              project: run.project,
              kind: "question",
              ref: run.ticket!,
              run_id: run.id,
              message: report.question ?? report.summary,
              url: issue.url,
            });
          } else if (report?.status === "blocked") {
            this.e.d.store.addNeedsYou({ project: run.project, kind: "blocked", ref: run.ticket!, run_id: run.id, message: report.summary, url: issue.url });
          }
          if (issue.state === "closed" || report?.status === "done" || report?.status === "question") {
            this.e.d.store.resolveNeedsYou({ project: run.project, kind: "retries", ref: run.ticket! });
          }
        } catch (err) {
          this.e.d.log(`settling triage ${run.ticket}: ${(err as Error).message}`);
        }
        await this.e.dropWorktree(p, run);
      }
      await this.e.release(claim, report?.status === "done" ? "" : `The run ended: ${run.outcome ?? "unknown"}.`);
      if (run.status === "waiting") this.e.d.store.updateRun(run.id, { status: "finished" });
    });
  }

  private projects = new Map<string, ProjectCtx>();

  async cycle(p: ProjectCtx, opts: { force?: boolean } = {}) {
    const job = p.cfg.jobs.triage;
    this.projects.set(p.key, p);
    if (!job.enabled || p.entry.paused.includes("triage")) return;
    if (!this.e.due(p.key, "triage", job.interval_min, opts.force)) return;
    const gh = this.e.d.gh;
    const now = this.e.now();
    await this.requeueAnswered(p);
    const waiting: Issue[] = [];
    for (const r of p.cfg.repos) {
      waiting.push(...(await listQueue(gh, r.repo, triageQueue(p.cfg, r.repo))));
    }
    const ordered = orderQueue(waiting, this.e.d.store.queueOrder(p.key, "triage"));
    const active = new Set(this.e.d.store.activeRuns().map((r) => r.ticket));
    const candidates: Issue[] = [];
    for (const issue of ordered) {
      const ref = refOf(issue.repo, issue.number);
      if (active.has(ref)) continue;
      const L = labelsFor(p.cfg, issue.repo);
      const queue = triageQueue(p.cfg, issue.repo);
      const comments = await gh.listComments(issue.repo, issue.number);
      const claims = await claimsOn(gh, issue.repo, issue.number, comments);
      const live = liveClaim(claims, "triage", now);
      const stale = staleClaim(claims, "triage", now);
      if (!live && stale && stale.user === this.e.d.login) {
        await this.clearStale(p, issue, stale);
        continue;
      }
      if (live || issue.assignees.length) continue;
      if (L.question && issue.labels.includes(L.question)) continue;
      // A search queue has no label to drop, so a ticket leaves it through its markers.
      if ("search" in queue && !(await this.stillWaiting(issue, comments))) continue;
      const state = backoffState(this.e.d.store.runsFor({ ticket: ref }), "triage", now);
      if (state === "exhausted") {
        this.e.d.store.addNeedsYou({
          project: p.key,
          kind: "retries",
          ref,
          message: `Triage ran ${MAX_ATTEMPTS} times without finishing ${shortOf(p.cfg, ref)}.`,
          url: issue.url,
        });
        continue;
      }
      if (state === "wait") continue;
      candidates.push(issue);
    }
    if (!this.e.canStartRuns()) return;
    let slots = Math.min(job.cap_per_instance - this.e.activeCount("triage", p.key), this.e.machineSlots());
    for (const issue of candidates) {
      if (slots <= 0) break;
      if (await this.launch(p, issue)) slots--;
    }
  }

  /**
   * Starts triage on one ticket now, past the job's cap and the machine cap (the owner's "Start
   * now"). The retry backoff doesn't apply either. Returns why it didn't start, or null.
   */
  async startNow(p: ProjectCtx, ref: string): Promise<string | null> {
    this.projects.set(p.key, p);
    const gh = this.e.d.gh;
    const { repo, number } = parseRef(ref);
    const issue = await gh.getIssue(repo, number);
    if (issue.state !== "open") return "The ticket is closed.";
    const queue = triageQueue(p.cfg, repo);
    if (!(await inQueue(gh, issue, queue))) return "The ticket isn't in the triage queue.";
    if (this.e.d.store.activeRuns().some((r) => r.ticket === ref)) return "A run on it is already active here.";
    if (issue.assignees.length) return `It's assigned to ${issue.assignees.join(", ")}.`;
    const L = labelsFor(p.cfg, repo);
    if (L.question && issue.labels.includes(L.question)) return "It's waiting on an answer to a question.";
    const comments = await gh.listComments(repo, number);
    if (liveClaim(await claimsOn(gh, repo, number, comments), "triage", this.e.now())) return "Another instance is working on it.";
    if ("search" in queue && !(await this.stillWaiting(issue, comments))) return "It's already triaged.";
    return (await this.launch(p, issue)) ? null : "The run couldn't start; see Recent activity.";
  }

  /** Claims, assigns and starts a triage run. False if it didn't start. */
  private async launch(p: ProjectCtx, issue: Issue): Promise<boolean> {
    const gh = this.e.d.gh;
    const ref = refOf(issue.repo, issue.number);
    const runId = this.e.newRunId("triage");
    const claim = await tryClaim(gh, issue.repo, issue.number, "triage", runId, this.e.d.instance);
    if (!claim) return false;
    await gh.addAssignees(issue.repo, issue.number, [this.e.d.login]);
    const earlier = await this.e.earlierRuns(p.cfg, ref, runId);
    const started = await this.e.launch({
      project: p,
      job: "triage",
      ticket: ref,
      repo: p.cfg.repos.find((r) => r.workers_start_here)?.repo ?? p.key,
      claim,
      brief: {
        target: ref,
        targetShort: shortOf(p.cfg, ref),
        claim: { comment_id: claim.commentId, job: "triage" },
        earlierRuns: earlier.runs,
        links: earlier.links,
      },
      timeoutMin: 120,
    });
    if (!started) await gh.removeAssignees(issue.repo, issue.number, [this.e.d.login]);
    return !!started;
  }

  /**
   * A search-queue ticket still waits for triage unless its latest triage marker is a spec, or a
   * question nobody has answered yet.
   */
  private async stillWaiting(issue: Issue, comments: Comment[]): Promise<boolean> {
    const gh = this.e.d.gh;
    const markers = (await trustedMarkers(gh, issue.repo, issue.number, comments)).filter(
      (m) => m.marker.kind === "spec" || (m.marker.kind === "question" && m.marker.fields.job === "triage"),
    );
    const last = markers.at(-1);
    if (!last) return true;
    if (last.marker.kind === "spec") return false;
    return !!(await findAnswer(gh, issue.repo, issue.number));
  }

  /**
   * A triage question takes the ticket out of the queue and adds the question label. Once someone
   * with write access answers it, the ticket goes back in the queue; the next run sees the answer
   * through the earlier-run links. Works from GitHub so any instance can requeue any instance's
   * question, and only for questions triage asked (job=triage), never implementation questions.
   */
  private async requeueAnswered(p: ProjectCtx) {
    const gh = this.e.d.gh;
    const store = this.e.d.store;
    for (const n of store.openNeedsYou(p.key).filter((x) => x.kind === "question" && x.run_id)) {
      if (store.getRun(n.run_id!)?.job !== "triage") continue;
      const { repo, number } = parseRef(n.ref);
      const L = labelsFor(p.cfg, repo);
      if (!L.question) {
        // No label to watch in this repo: answered questions show up through stillWaiting.
        if (await findAnswer(gh, repo, number)) store.resolveNeedsYou({ id: n.id });
        continue;
      }
      const issue = await gh.getIssue(repo, number);
      if (issue.state === "closed" || !issue.labels.includes(L.question)) store.resolveNeedsYou({ id: n.id });
    }
    for (const r of p.cfg.repos) {
      const L = labelsFor(p.cfg, r.repo);
      if (!L.question) continue;
      const queue = triageQueue(p.cfg, r.repo);
      for (const issue of await gh.listIssues(r.repo, { label: L.question })) {
        const ref = refOf(issue.repo, issue.number);
        const markers = await trustedMarkers(gh, issue.repo, issue.number);
        const q = markers.filter((m) => m.marker.kind === "question").at(-1);
        if (!q) continue; // A person's own use of the label.
        const job = q.marker.fields.job ?? store.getRun(q.marker.fields.run ?? "")?.job;
        if (job !== "triage") continue;
        if (markers.some((m) => m.marker.kind === "spec" && m.comment.created_at > q.comment.created_at)) continue;
        if (!(await findAnswer(gh, issue.repo, issue.number))) continue;
        await gh.removeLabel(issue.repo, issue.number, L.question).catch(() => {});
        if ("label" in queue && !issue.labels.includes(queue.label)) {
          await gh.addLabels(issue.repo, issue.number, [queue.label]);
        }
        store.resolveNeedsYou({ project: p.key, kind: "question", ref });
        store.addEvent({ project: p.key, kind: "requeued", message: `${shortOf(p.cfg, ref)} was answered and is back in triage` });
      }
    }
  }

  /**
   * A claim of ours that expired without being released (the machine stopped mid-run): release it,
   * remove the @me assignment only if this login's latest `assigned` event came within 10 minutes
   * after the claim, and say so on the ticket. Releasing it stops the sweep from repeating.
   */
  private async clearStale(p: ProjectCtx, issue: Issue, claim: Claim) {
    const gh = this.e.d.gh;
    const comment = (await gh.listComments(issue.repo, issue.number)).find((c) => c.id === claim.commentId);
    if (comment) await gh.updateComment(issue.repo, claim.commentId, `${comment.body}\n\nExpired.\n\nReleased.`);
    let unassigned = false;
    const at = claim.createdAt.getTime();
    if (issue.assignees.includes(this.e.d.login)) {
      const events = await gh.issueEvents(issue.repo, issue.number);
      const assigned = events
        .filter((e) => e.event === "assigned" && e.assignee === this.e.d.login)
        .map((e) => Date.parse(e.created_at))
        .sort((a, b) => b - a)[0];
      if (assigned && assigned >= at && assigned - at <= 10 * 60_000) {
        await gh.removeAssignees(issue.repo, issue.number, [this.e.d.login]);
        unassigned = true;
      }
    }
    await gh.postComment(
      issue.repo,
      issue.number,
      `Released a stale triage claim that expired without finishing${unassigned ? `, and removed the assignment it made` : ""}. The ticket is back in the triage queue.`,
    );
    this.e.d.store.addEvent({ project: p.key, kind: "stale-claim", message: `Cleared a stale triage claim on ${shortOf(p.cfg, refOf(issue.repo, issue.number))}` });
  }
}

/** The latest claim for a job that expired without being released, if no later claim exists. */
export function staleClaim(claims: Claim[], job: "triage" | "implement", now: Date): Claim | undefined {
  const mine = claims.filter((c) => c.job === job).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const last = mine.at(-1);
  if (!last || last.released) return undefined;
  return now.getTime() - last.renewedAt.getTime() >= CLAIM_LIFETIME_MS[job] ? last : undefined;
}
