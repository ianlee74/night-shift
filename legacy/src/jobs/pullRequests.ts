import path from "node:path";
import { claimsOn, firstMarker, liveClaim, trustedMarkers, tryClaim, type HeldClaim } from "../coordinator.js";
import { parseRef, refOf, shortOf, type Engine, type ProjectCtx } from "../engine.js";
import type { Comment, PullRequest } from "../github.js";
import { formatMarker, parseMarkers, type Claim } from "../markers.js";
import { labelsFor } from "../queue.js";
import type { RunRow } from "../store.js";
import { branchMerged, deleteLocalBranch, sharedCheckout } from "../worktrees.js";

/** Pull-request job (SPEC §6.3). Pure decision helpers are exported for tests. */

export interface RunMarker {
  runId: string;
  ticket: string;
  instance: string;
  playerFacing: boolean;
}

/**
 * The body's run marker, if the PR could be ours: not from a fork and carrying an implement run
 * marker. The author's write access is checked separately (SPEC §8).
 */
export function runMarkerOf(pr: PullRequest): RunMarker | null {
  if (pr.isCrossRepository) return null;
  const m = parseMarkers(pr.body).find((x) => x.kind === "run" && x.fields.job === "implement");
  if (!m) return null;
  return { runId: m.fields.id!, ticket: m.fields.ticket!, instance: m.fields.instance!, playerFacing: m.fields.player_facing === "true" };
}

/**
 * Why a PR doesn't pass the merge gate (empty when it does). What a merge needs (checks, reviews)
 * is the repo's own GitHub setup: the gate asks GitHub whether it can merge (CLEAN, or HAS_HOOKS),
 * and adds only the draft, base-branch and hold checks. UNSTABLE (a non-required check failing)
 * keeps waiting.
 */
export function gateFailures(pr: PullRequest, o: { defaultBranch: string; held?: boolean }): string[] {
  const out: string[] = [];
  if (pr.isDraft) out.push("draft");
  if (pr.mergeable !== "MERGEABLE") out.push(`mergeable=${pr.mergeable}`);
  if (pr.mergeStateStatus !== "CLEAN" && pr.mergeStateStatus !== "HAS_HOOKS") out.push(`state=${pr.mergeStateStatus}`);
  if (pr.baseRefName !== o.defaultBranch) out.push(`base is ${pr.baseRefName}`);
  if (o.held) out.push("held");
  return out;
}

/** A hold marker on this head: a resolver gave up, so no instance merges it until new commits. */
export function heldAt(markers: { marker: { kind: string; fields: Record<string, string> } }[], head: string): boolean {
  return markers.some((m) => m.marker.kind === "hold" && !!m.marker.fields.head && head.startsWith(m.marker.fields.head));
}

export interface Candidate {
  pr: PullRequest;
  marker: RunMarker;
}

export interface PlannedMerge extends Candidate {
  batchMarker: boolean;
}

/**
 * Orders a batch and decides which merges carry the batch marker (SPEC §6.3 step 4): every merge
 * but the last player-facing one carries it, and that one goes last. With another instance holding
 * a live merge claim ("last one out releases"), every merge carries it.
 */
export function planBatch(
  batch: Candidate[],
  o: { mergeOrder: string[]; shortOf: (repo: string) => string; batchMarker?: string; othersMerging: boolean },
): PlannedMerge[] {
  const rank = (c: Candidate) => {
    const i = o.mergeOrder.indexOf(o.shortOf(c.pr.repo));
    return i < 0 ? o.mergeOrder.length : i;
  };
  const sorted = [...batch].sort((a, b) => rank(a) - rank(b) || a.pr.createdAt.localeCompare(b.pr.createdAt));
  if (!o.batchMarker) return sorted.map((c) => ({ ...c, batchMarker: false }));
  const releasing = o.othersMerging ? undefined : sorted.filter((c) => c.marker.playerFacing).at(-1);
  const rest = sorted.filter((c) => c !== releasing).map((c) => ({ ...c, batchMarker: true }));
  return releasing ? [...rest, { ...releasing, batchMarker: false }] : rest;
}

/** A PR waits while an open, ready PR for the same ticket comes earlier in merge_order. */
export function blockedByOrder(c: Candidate, ready: Candidate[], mergeOrder: string[], shortOf: (repo: string) => string): boolean {
  const idx = (repo: string) => {
    const i = mergeOrder.indexOf(shortOf(repo));
    return i < 0 ? mergeOrder.length : i;
  };
  return ready.some(
    (o) => o.pr !== c.pr && o.marker.ticket.toLowerCase() === c.marker.ticket.toLowerCase() && idx(o.pr.repo) < idx(c.pr.repo),
  );
}

export function mergeSubject(pr: PullRequest, batchMarker: string | null): string {
  const owner = pr.repo.split("/")[0];
  return `Merge pull request #${pr.number} from ${owner}/${pr.headRefName}${batchMarker ? ` ${batchMarker}` : ""}`;
}

export interface PrView {
  ref: string;
  short: string;
  title: string;
  url: string;
  ours: boolean;
  creator: string | null;
  ticket: string | null;
  playerFacing: boolean;
  checks: string | null;
  draft: boolean;
  mergeable: string;
  gate: string[];
  readyAt: string | null;
  conflictAt: string | null;
  claim: { job: string; instance: string; at: string } | null;
  next: string;
}

interface Seen {
  c: Candidate;
  comments: Comment[];
  claims: Claim[];
  markers: Awaited<ReturnType<typeof trustedMarkers>>;
}

export class PullRequestsJob {
  private projects = new Map<string, ProjectCtx>();
  /** Last view per project, for the UI. */
  readonly views = new Map<string, { at: string; prs: PrView[]; unreleased: string[]; notOurs: number }>();

  constructor(private e: Engine) {
    e.onDone("resolve", (run, _res, report) => this.settleResolver(run, report?.status ?? null, report?.summary ?? ""));
    e.onDone("release-note", (run, _res, report) => this.settleNote(run, report?.note ?? null));
  }

  private grace(p: ProjectCtx) {
    return p.cfg.jobs.pull_requests.creator_grace_min * 60_000;
  }

  private short(p: ProjectCtx) {
    return (repo: string) => p.cfg.repos.find((r) => r.repo.toLowerCase() === repo.toLowerCase())?.short ?? repo;
  }

  private defaultBranchOf(p: ProjectCtx, repo: string) {
    return this.e.defaultBranchOf(p, repo);
  }

  async collect(p: ProjectCtx): Promise<{ ours: Seen[]; notOurs: PullRequest[] }> {
    const gh = this.e.d.gh;
    const ours: Seen[] = [];
    const notOurs: PullRequest[] = [];
    // One query for every repo's open PRs, comments included, so a cycle doesn't read each PR's
    // comments separately (SPEC §2.4). A PR with more comments than the query carries is read here.
    for (const listed of await gh.listOpenPRsIn(p.cfg.repos.map((r) => r.repo), { comments: true })) {
      const { comments: carried, ...pr } = listed;
      const marker = runMarkerOf(pr);
      if (!marker || !["admin", "maintain", "write"].includes(await gh.permission(pr.repo, pr.author))) {
        notOurs.push(pr);
        continue;
      }
      const comments = carried ?? (await gh.listComments(pr.repo, pr.number));
      const markers = await trustedMarkers(gh, pr.repo, pr.number, comments);
      const claims = await claimsOn(gh, pr.repo, pr.number, comments);
      ours.push({ c: { pr, marker }, comments, claims, markers });
    }
    return { ours, notOurs };
  }

  async cycle(p: ProjectCtx, opts: { force?: boolean } = {}) {
    const job = p.cfg.jobs.pull_requests;
    this.projects.set(p.key, p);
    if (!job.enabled || p.entry.paused.includes("pull_requests")) return;
    if (!this.e.due(p.key, "pull_requests", job.interval_min, opts.force)) return;
    await this.settleResolveClaims(p);
    let { ours, notOurs } = await this.collect(p);
    const merged = await this.mergeReady(p, ours);
    if (merged) ({ ours, notOurs } = await this.collect(p));
    await this.conflictSweep(p, ours);
    await this.cleanup(p, ours);
    await this.buildView(p, ours, notOurs);
  }

  // ----- merging -----

  private async mergeReady(p: ProjectCtx, ours: Seen[]): Promise<number> {
    const gh = this.e.d.gh;
    const job = p.cfg.jobs.pull_requests;
    const now = this.e.now();
    const me = this.e.d.instance;
    const ready: (Seen & { readyAt: Date })[] = [];
    const held = await this.manualReviewHolds(p, ours);
    for (const s of ours) {
      const { pr } = s.c;
      const db = await this.defaultBranchOf(p, pr.repo);
      if (gateFailures(pr, { defaultBranch: db, held: heldAt(s.markers, pr.headRefOid) }).length) continue;
      if (held.has(this.fullTicket(p, s.c.marker.ticket).toLowerCase())) continue;
      let rm = firstMarker(s.markers, "ready", (f) => pr.headRefOid.startsWith(f.head!) || f.head === pr.headRefOid);
      let readyAt: Date;
      if (rm) readyAt = new Date(rm.marker.fields.at!);
      else {
        readyAt = now;
        await gh.postComment(pr.repo, pr.number, `${formatMarker("ready", { head: pr.headRefOid, at: now.toISOString() })}\nReady to merge at ${pr.headRefOid.slice(0, 7)}.`);
      }
      ready.push({ ...s, readyAt });
    }
    // Who may merge now: the creator at once, anyone else after the grace with no live merge claim.
    const othersMerging = ours.some((s) => {
      const c = liveClaim(s.claims, "merge", now);
      return c && c.instance !== me;
    });
    const mayMerge = ready.filter((s) => {
      const live = liveClaim(s.claims, "merge", now);
      if (live) return false;
      if (s.c.marker.instance === me) return true;
      return now.getTime() - s.readyAt.getTime() >= this.grace(p);
    });
    const readyCands = ready.map((s) => s.c);
    const groups = this.mergeGroups(p, ours, mayMerge, readyCands);
    if (!groups.length) {
      await this.checkDangling(p, othersMerging);
      return 0;
    }
    // Claim every PR of a group, check them all, and merge the group only if every one still
    // passes: a ticket's PRs land together or not at all.
    const checked: { c: Candidate; claim: HeldClaim }[] = [];
    for (const group of groups) {
      const claimed: { s: Seen; claim: HeldClaim }[] = [];
      for (const s of group) {
        const claim = await tryClaim(gh, s.c.pr.repo, s.c.pr.number, "merge", this.e.newRunId("merge"), me);
        if (claim) claimed.push({ s, claim });
      }
      const fresh: { c: Candidate; claim: HeldClaim }[] = [];
      const problems: string[] = [];
      if (claimed.length < group.length) problems.push("another instance claimed one of its PRs");
      for (const h of claimed) {
        const pr = await gh.getPR(h.s.c.pr.repo, h.s.c.pr.number);
        const db = await this.defaultBranchOf(p, pr.repo);
        const fails = gateFailures(pr, { defaultBranch: db });
        if (fails.length || pr.headRefOid !== h.s.c.pr.headRefOid) problems.push(fails.join(", ") || "new commits");
        fresh.push({ c: { pr, marker: h.s.c.marker }, claim: h.claim });
      }
      if (problems.length) {
        const why = `Not merged: ${[...new Set(problems)].join("; ")}.`;
        for (const h of fresh) await this.e.release(h.claim, why);
        continue;
      }
      checked.push(...fresh);
    }
    const plan = planBatch(
      checked.map((x) => x.c),
      { mergeOrder: job.merge_order, shortOf: this.short(p), batchMarker: job.release?.batch_marker, othersMerging },
    );
    let count = 0;
    const moved = new Set<string>();
    for (const step of plan) {
      const claim = checked.find((x) => x.c.pr === step.pr)!.claim;
      const subject = mergeSubject(step.pr, step.batchMarker ? job.release!.batch_marker : null);
      try {
        await gh.mergePR(step.pr.repo, step.pr.number, { method: "merge", subject, sha: step.pr.headRefOid });
        count++;
        moved.add(step.pr.repo);
        this.e.d.store.addEvent({ project: p.key, kind: "merged", message: `Merged ${shortOf(p.cfg, refOf(step.pr.repo, step.pr.number))}${step.batchMarker ? " (batched)" : ""}` });
        await this.e.release(claim, "Merged.");
        try {
          await gh.deleteBranch(step.pr.repo, step.pr.headRefName);
        } catch {}
        await this.closeTicket(p, step);
        const releases = !!job.release && !step.batchMarker && step.pr.repo.toLowerCase() === p.key.toLowerCase();
        if (releases) await this.startReleaseNote(p, step.pr);
      } catch (err) {
        await this.e.release(claim, `Merge failed: ${(err as Error).message.slice(0, 200)}`);
        this.e.d.store.addEvent({ project: p.key, kind: "merge-failed", message: `Could not merge ${shortOf(p.cfg, refOf(step.pr.repo, step.pr.number))}: ${(err as Error).message.slice(0, 200)}` });
      }
    }
    for (const repo of moved) {
      await this.e.syncShared(p, repo, "after merging").catch((e) => this.e.d.log(`syncing ${repo}: ${(e as Error).message}`));
    }
    return count;
  }

  /**
   * Which PRs merge this cycle, as groups that merge all or nothing. With ticket_prs: together, a
   * ticket's open PRs form one group, merged only when every one of them may merge now and this
   * instance has no implement run still working on the ticket (workers open PRs as drafts and mark
   * them ready together, so another instance's unfinished work shows as a draft). With independent,
   * each PR is its own group and waits only for earlier repos in merge_order.
   */
  private mergeGroups(p: ProjectCtx, ours: Seen[], mayMerge: Seen[], readyCands: Candidate[]): Seen[][] {
    const job = p.cfg.jobs.pull_requests;
    if (job.ticket_prs === "independent") {
      return mayMerge.filter((s) => !blockedByOrder(s.c, readyCands, job.merge_order, this.short(p))).map((s) => [s]);
    }
    const byTicket = new Map<string, Seen[]>();
    for (const s of ours) {
      const t = this.fullTicket(p, s.c.marker.ticket).toLowerCase();
      byTicket.set(t, [...(byTicket.get(t) ?? []), s]);
    }
    const working = new Set(
      this.e.d.store
        .activeRuns()
        .filter((r) => r.job === "implement" && r.status !== "waiting" && r.ticket)
        .map((r) => r.ticket!.toLowerCase()),
    );
    const out: Seen[][] = [];
    for (const [t, all] of byTicket) {
      if (working.has(t)) continue;
      const now = all.map((s) => mayMerge.find((m) => m.c.pr === s.c.pr));
      if (now.every((s) => s)) out.push(now as Seen[]);
    }
    return out;
  }

  /**
   * Tickets carrying the manual-review label (people add and remove it, never the app). None of
   * their PRs merge; each one with a ready-looking PR shows in Needs you until the label is gone.
   */
  private async manualReviewHolds(p: ProjectCtx, ours: Seen[]): Promise<Set<string>> {
    const out = new Set<string>();
    const tickets = new Map<string, Seen[]>();
    for (const s of ours) {
      const t = this.fullTicket(p, s.c.marker.ticket);
      tickets.set(t, [...(tickets.get(t) ?? []), s]);
    }
    for (const [t, prs] of tickets) {
      const { repo, number } = parseRef(t);
      const label = labelsFor(p.cfg, repo).manual_review;
      if (!label) continue;
      let issue;
      try {
        issue = await this.e.d.gh.getIssue(repo, number);
      } catch {
        continue;
      }
      if (issue.labels.some((l) => l.toLowerCase() === label.toLowerCase())) {
        out.add(t.toLowerCase());
        this.e.d.store.addNeedsYou({
          project: p.key,
          kind: "manual-review",
          ref: t,
          url: issue.url,
          message: `${shortOf(p.cfg, t)} has the ${label} label, so its PRs wait for you to test: ${prs.map((s) => s.c.pr.url).join(" ")}. Remove the label once it passes, or comment on the ticket with what's wrong.`,
        });
      } else {
        this.e.d.store.resolveNeedsYou({ project: p.key, kind: "manual-review", ref: t });
      }
    }
    return out;
  }

  /**
   * The "Tested, merge" button: a person tested the ticket's PRs, so the manual-review label comes
   * off (as them) with a comment saying so, and the next cycle merges as usual.
   */
  async markTested(p: ProjectCtx, ticket: string): Promise<void> {
    const { repo, number } = parseRef(ticket);
    const label = labelsFor(p.cfg, repo).manual_review;
    if (!label) throw new Error(`${repo} has no manual-review label`);
    const gh = this.e.d.gh;
    const issue = await gh.getIssue(repo, number);
    const have = issue.labels.find((l) => l.toLowerCase() === label.toLowerCase());
    if (have) await gh.removeLabel(repo, number, have);
    await gh.postComment(repo, number, `Tested and approved for merge from Night Shift; removed the ${label} label.`);
    this.e.d.store.resolveNeedsYou({ project: p.key, kind: "manual-review", ref: ticket });
    this.e.d.store.addEvent({ project: p.key, kind: "tested", message: `${shortOf(p.cfg, ticket)} marked tested` });
  }

  /** Close the ticket when the PR's closing keyword didn't fire (cross-repo, for example). */
  private async closeTicket(p: ProjectCtx, c: Candidate) {
    const t = parseRef(c.marker.ticket.includes("/") ? c.marker.ticket : this.fromShort(p, c.marker.ticket));
    if (!c.pr.closingIssues.some((x) => x.repo.toLowerCase() === t.repo.toLowerCase() && x.number === t.number)) return;
    const gh = this.e.d.gh;
    const issue = await gh.getIssue(t.repo, t.number);
    if (issue.state === "closed") return;
    await gh.postComment(t.repo, t.number, `Closed by ${c.pr.url}, merged by Night Shift.`);
    await gh.closeIssue(t.repo, t.number, "completed");
  }

  private fromShort(p: ProjectCtx, ref: string) {
    const i = ref.lastIndexOf("#");
    const r = p.cfg.repos.find((x) => x.short === ref.slice(0, i));
    return `${r?.repo ?? ref.slice(0, i)}#${ref.slice(i + 1)}`;
  }

  // ----- release batch and notes -----

  /** Our merged player-facing PRs since the PR carrying the last release-note marker. */
  async unreleasedPlayerFacing(p: ProjectCtx): Promise<PullRequest[]> {
    if (!p.cfg.jobs.pull_requests.release) return [];
    const gh = this.e.d.gh;
    const since = new Date(this.e.now().getTime() - 60 * 86_400_000).toISOString();
    const merged = (await Promise.all(p.cfg.repos.map((r) => gh.listMergedPRs(r.repo, since)))).flat();
    merged.sort((a, b) => (b.mergedAt ?? "").localeCompare(a.mergedAt ?? ""));
    const out: PullRequest[] = [];
    for (const pr of merged.slice(0, 100)) {
      const m = runMarkerOf(pr);
      // Release-note markers are only ever on our PRs; skip reading comments on anyone else's.
      if (m && (await trustedMarkers(gh, pr.repo, pr.number)).some((x) => x.marker.kind === "release-note")) break;
      // A merge without the batch marker on the default repo released already.
      const subj = pr.mergeCommitSubject ?? "";
      const releasedHere = pr.repo.toLowerCase() === p.key.toLowerCase() && !subj.includes(p.cfg.jobs.pull_requests.release.batch_marker);
      if (m?.playerFacing) out.push(pr);
      if (releasedHere && out.length > 1) break;
    }
    return out;
  }

  private async checkDangling(p: ProjectCtx, othersMerging: boolean) {
    if (!p.cfg.jobs.pull_requests.release || othersMerging) return;
    const list = await this.unreleasedPlayerFacing(p);
    if (!list.length) {
      this.e.d.store.resolveNeedsYou({ project: p.key, kind: "release", ref: p.key });
      return;
    }
    const newest = list[0]!;
    if (!(newest.mergeCommitSubject ?? "").includes(p.cfg.jobs.pull_requests.release.batch_marker)) return;
    this.e.d.store.addNeedsYou({
      project: p.key,
      kind: "release",
      ref: p.key,
      message: `${list.length} player-facing PR(s) merged with ${p.cfg.jobs.pull_requests.release.batch_marker} and not released yet. They release with the next player-facing merge, or use Release now.`,
    });
  }

  private async startReleaseNote(p: ProjectCtx, releasing: PullRequest) {
    if (!p.cfg.release_notes) return;
    const gh = this.e.d.gh;
    const marks = await trustedMarkers(gh, releasing.repo, releasing.number);
    if (marks.some((m) => m.marker.kind === "release-note")) return;
    const batch = (await this.unreleasedPlayerFacing(p)).filter((x) => x.number !== releasing.number || x.repo !== releasing.repo);
    const all = [releasing, ...batch].filter((x) => runMarkerOf(x)?.playerFacing);
    if (!all.length) return;
    const ref = refOf(releasing.repo, releasing.number);
    await this.e.launch({
      project: p,
      job: "release-note",
      pr: ref,
      repo: releasing.repo,
      noWorktree: true,
      model: "haiku",
      maxTurns: 30,
      timeoutMin: 20,
      brief: {
        target: ref,
        targetShort: shortOf(p.cfg, ref),
        extra: {
          task: "Write one player-facing release note for this batch in the project's voice. Read each PR and its ticket with gh. Output the note in the report's note field (under 1800 characters). Post nothing.",
          tag: `merge-${releasing.headRefOid.slice(0, 12)}`,
          prs: all.map((x) => ({ pr: shortOf(p.cfg, refOf(x.repo, x.number)), title: x.title, url: x.url })),
        },
      },
    });
  }

  private async settleNote(run: RunRow, note: string | null) {
    const p = this.projects.get(run.project);
    if (!p || !run.pr || !p.cfg.release_notes) return;
    const gh = this.e.d.gh;
    const { repo, number } = parseRef(run.pr);
    await this.e.dropWorktree(p, run);
    const marks = await trustedMarkers(gh, repo, number);
    if (marks.some((m) => m.marker.kind === "release-note")) return;
    if (!note) {
      this.e.d.store.addNeedsYou({ project: p.key, kind: "release", ref: run.pr, run_id: run.id, message: "The release-note run wrote no note." });
      return;
    }
    const wf = p.cfg.release_notes.workflow;
    const pr = await gh.getPR(repo, number);
    const tag = `merge-${pr.headRefOid.slice(0, 12)}`;
    if (!(await gh.workflowExists(p.key, wf))) {
      this.e.d.store.addNeedsYou({ project: p.key, kind: "release", ref: run.pr, run_id: run.id, message: `Release note ready but ${wf} is not installed. Draft:\n\n${note}` });
      return;
    }
    // Marker first, so a second instance never posts the same release twice.
    await gh.postComment(repo, number, `${formatMarker("release-note", { tag, run: run.id })}\nRelease note posted through ${wf}.`);
    try {
      await gh.dispatchWorkflow(p.key, wf, p.defaultBranch, { tag, note, test: "false" });
    } catch (err) {
      // The marker is already up, so no instance will retry: hand the draft to a person.
      this.e.d.store.addNeedsYou({ project: p.key, kind: "release", ref: run.pr, run_id: run.id, message: `Could not run ${wf} (${(err as Error).message.slice(0, 200)}). Post this note by hand:

${note}` });
      return;
    }
    this.e.d.store.addEvent({ run_id: run.id, project: p.key, kind: "release-note", message: `Posted the release note for ${shortOf(p.cfg, run.pr)}` });
  }

  // ----- conflicts -----

  private async conflictSweep(p: ProjectCtx, ours: Seen[]) {
    const gh = this.e.d.gh;
    const me = this.e.d.instance;
    const now = this.e.now();
    for (const s of ours) {
      const { pr } = s.c;
      if (pr.mergeable !== "CONFLICTING") continue;
      const ref = refOf(pr.repo, pr.number);
      let cm = firstMarker(s.markers, "conflict", (f) => f.head === pr.headRefOid && f.base === pr.baseRefOid);
      let at: Date;
      if (cm) at = new Date(cm.marker.fields.at!);
      else {
        at = now;
        await gh.postComment(
          pr.repo,
          pr.number,
          `${formatMarker("conflict", { head: pr.headRefOid, base: pr.baseRefOid, at: now.toISOString() })}\nThis PR conflicts with ${pr.baseRefName}.`,
        );
      }
      if (liveClaim(s.claims, "resolve", now)) continue;
      const creator = s.c.marker.instance === me;
      if (!creator && now.getTime() - at.getTime() < this.grace(p)) continue;
      if (!this.e.canStartRuns() || this.e.machineSlots() <= 0) continue;
      const runId = this.e.newRunId("resolve");
      const claim = await tryClaim(gh, pr.repo, pr.number, "resolve", runId, me);
      if (!claim) continue;
      this.e.holdClaim(claim);
      const message = `${pr.baseRefName} moved and your PR ${pr.url} conflicts: merge origin/${pr.baseRefName} (never rebase or force-push), resolve, re-check, push to ${pr.headRefName}. Stop and report blocked if the conflict is not mechanical. Your resolve claim is comment ${claim.commentId} on that PR (run ${runId}). End with a run report.`;
      if (creator) {
        const built = this.e.d.store.getRun(s.c.marker.runId) ?? this.e.d.store.runsFor({ ticket: this.fullTicket(p, s.c.marker.ticket) }).filter((r) => r.job === "implement").at(-1);
        const last = built ? this.e.d.store.runsFor({ ticket: built.ticket ?? "" }).filter((r) => r.provider_session_id === built.provider_session_id).at(-1) ?? built : undefined;
        if (last && !this.e.handles.has(last.id)) {
          const resumed = await this.e.resume({ run: last, message, runId, pr: ref });
          if (resumed) continue;
        }
      }
      const ticket = this.fullTicket(p, s.c.marker.ticket);
      const earlier = await this.e.earlierRuns(p.cfg, ticket, runId);
      const started = await this.e.launch({
        project: p,
        job: "resolve",
        pr: ref,
        ticket,
        repo: pr.repo,
        branch: pr.headRefName,
        claim,
        brief: {
          target: ref,
          targetShort: shortOf(p.cfg, ref),
          claim: { comment_id: claim.commentId, job: "resolve" },
          earlierRuns: earlier.runs,
          links: earlier.links,
          extra: { base_ref: pr.baseRefName, head_ref: pr.headRefName, base_sha: pr.baseRefOid },
        },
        timeoutMin: 90,
      });
      if (!started) await this.e.release(claim, "The resolver could not start.");
    }
  }

  private fullTicket(p: ProjectCtx, t: string) {
    return t.includes("/") ? t : this.fromShort(p, t);
  }

  /** Releases resolve claims whose run has ended (resumed creator sessions end as implement runs). */
  private async settleResolveClaims(p: ProjectCtx) {
    for (const c of this.e.heldClaims().filter((x) => x.job === "resolve")) {
      if (this.e.handles.has(c.runId)) continue;
      const run = this.e.d.store.getRun(c.runId);
      if (run && run.job === "resolve") continue; // settled by settleResolver
      if (!p.cfg.repos.some((r) => r.repo.toLowerCase() === c.repo.toLowerCase())) continue;
      let status: string | null = null;
      let summary = "";
      try {
        const rep = run?.report_json ? (JSON.parse(run.report_json) as { status: string; summary: string }) : null;
        status = rep?.status ?? null;
        summary = rep?.summary ?? "";
      } catch {}
      await this.afterResolve(p, refOf(c.repo, c.number), c, status, summary, run?.id ?? null);
    }
  }

  private async settleResolver(run: RunRow, status: string | null, summary: string) {
    const p = this.projects.get(run.project);
    if (!p || !run.pr) return;
    await this.afterResolve(p, run.pr, this.e.claimFor(run.pr, "resolve"), status, summary, run.id);
    if (run.status === "waiting") this.e.d.store.updateRun(run.id, { status: "finished" });
    await this.e.dropWorktree(p, run);
  }

  private async afterResolve(p: ProjectCtx, ref: string, claim: HeldClaim | undefined, status: string | null, summary: string, runId: string | null) {
    const { repo, number } = parseRef(ref);
    const pr = await this.e.d.gh.getPR(repo, number);
    if (pr.mergeable === "CONFLICTING" || (status && status !== "done")) {
      this.e.d.store.addNeedsYou({
        project: p.key,
        kind: "conflict",
        ref,
        run_id: runId,
        message: `The merge conflict on ${shortOf(p.cfg, ref)} was not resolved${summary ? `: ${summary.slice(0, 300)}` : "."}`,
        url: pr.url,
      });
      // Durable, so no other instance merges this head while a person looks at it.
      const marks = await trustedMarkers(this.e.d.gh, repo, number);
      if (pr.state === "OPEN" && !heldAt(marks, pr.headRefOid)) {
        await this.e.d.gh.postComment(
          repo,
          number,
          `${formatMarker("hold", { head: pr.headRefOid, at: this.e.now().toISOString() })}\nNot merging ${pr.headRefOid.slice(0, 7)}: the merge conflict needs a person. New commits lift the hold.`,
        );
      }
    } else {
      this.e.d.store.resolveNeedsYou({ project: p.key, kind: "conflict", ref });
    }
    await this.e.release(claim, pr.mergeable === "CONFLICTING" ? "Not resolved." : "Resolved.");
  }

  // ----- cleanup (step 8) -----

  private async cleanup(p: ProjectCtx, ours: Seen[]) {
    const gh = this.e.d.gh;
    const openTickets = new Set(ours.map((s) => this.fullTicket(p, s.c.marker.ticket).toLowerCase()));
    const done = new Map<string, boolean>();
    for (const run of this.e.d.store.listRuns({ project: p.key, limit: 500 }).rows) {
      if (!run.worktree || !run.ticket || this.e.handles.has(run.id)) continue;
      if (run.status === "running" || run.status === "queued") continue;
      if (!run.worktree || !(await import("node:fs")).existsSync(run.worktree)) continue;
      const t = run.ticket.toLowerCase();
      if (openTickets.has(t)) continue;
      if (!done.has(t)) {
        const { repo, number } = parseRef(run.ticket);
        try {
          done.set(t, (await gh.getIssue(repo, number)).state === "closed");
        } catch {
          done.set(t, false);
        }
      }
      if (!done.get(t)) continue;
      const res = await this.e.dropSession(p, run);
      if (!res.removed) {
        const kept = res.worktrees.filter((w) => !w.removed).map((w) => w.dir);
        this.e.d.store.addNeedsYou({ project: p.key, kind: "cleanup", ref: run.ticket, run_id: run.id, message: `Kept ${kept.length ? kept.join(", ") : run.worktree}: it has changes or files git doesn't track.` });
        continue;
      }
      for (const w of res.worktrees) {
        if (!w.branch || !w.checkout) continue;
        const r = p.cfg.repos.find((x) => {
          try {
            return path.resolve(sharedCheckout(p.cfg, p.entry, x.repo)).toLowerCase() === path.resolve(w.checkout!).toLowerCase();
          } catch {
            return false;
          }
        });
        if (!r) continue;
        const db = await this.defaultBranchOf(p, r.repo);
        if (await branchMerged(w.checkout, db, w.branch)) await deleteLocalBranch(w.checkout, w.branch);
      }
      if (run.status === "waiting") this.e.d.store.updateRun(run.id, { status: "finished" });
      this.e.d.store.addEvent({ run_id: run.id, project: p.key, kind: "cleanup", message: `Cleaned up ${shortOf(p.cfg, run.ticket)}` });
    }
  }

  // ----- view for the UI -----

  private async buildView(p: ProjectCtx, ours: Seen[], notOurs: PullRequest[]) {
    const now = this.e.now();
    const job = p.cfg.jobs.pull_requests;
    const views: PrView[] = [];
    for (const s of ours) {
      const { pr, marker } = s.c;
      const db = await this.defaultBranchOf(p, pr.repo);
      const gate = gateFailures(pr, { defaultBranch: db, held: heldAt(s.markers, pr.headRefOid) });
      const rm = firstMarker(s.markers, "ready", (f) => f.head === pr.headRefOid);
      const cm = firstMarker(s.markers, "conflict", (f) => f.head === pr.headRefOid && f.base === pr.baseRefOid);
      const live = liveClaim(s.claims, "merge", now) ?? liveClaim(s.claims, "resolve", now);
      let next = "waiting";
      if (live) next = `${live.job} by ${live.instance}`;
      else if (pr.mergeable === "CONFLICTING") next = "resolve conflict";
      else if (!gate.length) next = marker.instance === this.e.d.instance ? "merge" : "merge after grace";
      else next = gate.join(", ");
      const ref = refOf(pr.repo, pr.number);
      views.push({
        ref,
        short: shortOf(p.cfg, ref),
        title: pr.title,
        url: pr.url,
        ours: true,
        creator: marker.instance,
        ticket: marker.ticket,
        playerFacing: marker.playerFacing,
        checks: pr.checks,
        draft: pr.isDraft,
        mergeable: pr.mergeable,
        gate,
        readyAt: rm?.marker.fields.at ?? null,
        conflictAt: cm?.marker.fields.at ?? null,
        claim: live ? { job: live.job, instance: live.instance, at: live.createdAt.toISOString() } : null,
        next,
      });
    }
    let unreleased: string[] = [];
    try {
      unreleased = (await this.unreleasedPlayerFacing(p)).map((x) => shortOf(p.cfg, refOf(x.repo, x.number)));
    } catch {}
    this.views.set(p.key, { at: now.toISOString(), prs: views, unreleased, notOurs: notOurs.length });
  }
}
