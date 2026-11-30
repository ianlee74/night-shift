import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Comment, GitHub, Issue, IssueEvent, Permission, PullRequest } from "../src/github.js";
import type { RunHandle, RunResult, Runner, RunSpec } from "../src/runner.js";
import { repoDirName, sessionDirFor } from "../src/worktrees.js";

/** In-memory GitHub for tests. Only what the jobs use; anything else throws. */
export class FakeGitHub {
  issues = new Map<string, Issue>();
  comments = new Map<string, Comment[]>();
  events = new Map<string, IssueEvent[]>();
  prs: PullRequest[] = [];
  perms = new Map<string, Permission>();
  writes: string[] = [];
  merges: { repo: string; n: number; subject: string }[] = [];
  dispatches: { repo: string; file: string; inputs: Record<string, string> }[] = [];
  workflows = new Set<string>();
  private nextId = 1000;
  clock: () => Date = () => new Date();
  /** What blockedUntil() reports: set it to act as if GitHub rate-limited us. */
  blocked: Date | null = null;
  /** Whether listOpenPRsIn({comments}) carries comments (false: as if a PR had too many). */
  listingCarriesComments = true;
  /** Every call made through asGitHub(), by method name. */
  calls: string[] = [];

  constructor(readonly login = "bot") {
    this.perms.set(login, "admin");
  }

  addIssue(repo: string, number: number, o: Partial<Issue> = {}): Issue {
    const i: Issue = {
      repo,
      number,
      title: `Issue ${number}`,
      state: "open",
      created_at: new Date(Date.UTC(2026, 0, number)).toISOString(),
      closed_at: null,
      labels: [],
      assignees: [],
      url: `https://github.com/${repo}/issues/${number}`,
      ...o,
    };
    this.issues.set(`${repo}#${number}`, i);
    return i;
  }

  /** Adds a comment as `user` at `at` (defaults: the bot, now). */
  comment(repo: string, n: number, body: string, user = this.login, at = this.clock()): Comment {
    const c: Comment = { id: this.nextId++, body, created_at: at.toISOString(), updated_at: at.toISOString(), user };
    const k = `${repo}#${n}`;
    this.comments.set(k, [...(this.comments.get(k) ?? []), c]);
    return c;
  }

  private issue(repo: string, n: number) {
    const i = this.issues.get(`${repo}#${n}`);
    if (!i) throw new Error(`no issue ${repo}#${n}`);
    return i;
  }

  asGitHub(): GitHub {
    const self = this;
    const impl: Partial<GitHub> = {
      blockedUntil() {
        return self.blocked;
      },
      async viewerLogin() {
        return self.login;
      },
      async repo(repo) {
        return { full_name: repo, default_branch: "main", permissions: { admin: true, push: true } } as never;
      },
      async listIssues(repo, o) {
        return [...self.issues.values()].filter(
          (i) => i.repo === repo && i.state === (o?.state ?? "open") && (!o?.label || i.labels.includes(o.label)),
        );
      },
      async searchIssues(query, repo) {
        // Understands is:open, label:"x" / label:x, -label:..., no:label, no:assignee.
        const terms = query.match(/-?[a-z]+:(?:"[^"]*"|\S+)/g) ?? [];
        return [...self.issues.values()].filter((i) => {
          if (i.repo !== repo || i.state !== "open") return false;
          for (const t of terms) {
            const neg = t.startsWith("-");
            const [k, ...rest] = t.replace(/^-/, "").split(":");
            const v = rest.join(":").replace(/^"|"$/g, "");
            let hit = true;
            if (k === "label") hit = i.labels.includes(v);
            else if (k === "no" && v === "label") hit = i.labels.length === 0;
            else if (k === "no" && v === "assignee") hit = i.assignees.length === 0;
            else continue;
            if (hit === neg) return false;
          }
          return true;
        });
      },
      async getIssue(repo, n) {
        return structuredClone(self.issue(repo, n));
      },
      async listComments(repo, n) {
        return structuredClone(self.comments.get(`${repo}#${n}`) ?? []);
      },
      async postComment(repo, n, body) {
        self.writes.push(`comment ${repo}#${n}`);
        return self.comment(repo, n, body);
      },
      async updateComment(repo, id, body) {
        self.writes.push(`edit ${id}`);
        for (const list of self.comments.values()) {
          const c = list.find((x) => x.id === id);
          if (c) {
            c.body = body;
            c.updated_at = self.clock().toISOString();
            return;
          }
        }
        throw new Error(`no comment ${id}`);
      },
      async addLabels(repo, n, labels) {
        self.writes.push(`label+ ${repo}#${n} ${labels.join(",")}`);
        const i = self.issues.get(`${repo}#${n}`);
        if (i) i.labels = [...new Set([...i.labels, ...labels])];
        const pr = self.prs.find((p) => p.repo === repo && p.number === n);
        if (pr) pr.labels = [...new Set([...pr.labels, ...labels])];
      },
      async removeLabel(repo, n, label) {
        self.writes.push(`label- ${repo}#${n} ${label}`);
        const i = self.issue(repo, n);
        i.labels = i.labels.filter((l) => l !== label);
      },
      async addAssignees(repo, n, logins) {
        self.writes.push(`assign ${repo}#${n} ${logins.join(",")}`);
        const i = self.issue(repo, n);
        i.assignees = [...new Set([...i.assignees, ...logins])];
        const k = `${repo}#${n}`;
        for (const l of logins) self.events.set(k, [...(self.events.get(k) ?? []), { event: "assigned", created_at: self.clock().toISOString(), actor: self.login, assignee: l }]);
      },
      async removeAssignees(repo, n, logins) {
        self.writes.push(`unassign ${repo}#${n} ${logins.join(",")}`);
        const i = self.issue(repo, n);
        i.assignees = i.assignees.filter((a) => !logins.includes(a));
      },
      async issueEvents(repo, n) {
        return self.events.get(`${repo}#${n}`) ?? [];
      },
      async closeIssue(repo, n) {
        self.issue(repo, n).state = "closed";
      },
      async permission(_repo, login) {
        return self.perms.get(login) ?? "none";
      },
      async listOpenPRs(repo) {
        return self.prs.filter((p) => p.repo === repo && p.state === "OPEN");
      },
      async listOpenPRsIn(repos, o) {
        return repos.flatMap((repo) =>
          self.prs
            .filter((p) => p.repo === repo && p.state === "OPEN")
            .map((p) => (o?.comments && self.listingCarriesComments ? { ...p, comments: structuredClone(self.comments.get(`${repo}#${p.number}`) ?? []) } : p)),
        );
      },
      async getPR(repo, n) {
        const pr = self.prs.find((p) => p.repo === repo && p.number === n);
        if (!pr) throw new Error(`no PR ${repo}#${n}`);
        return structuredClone(pr);
      },
      async listMergedPRs(repo, since) {
        return self.prs
          .filter((p) => p.repo === repo && p.state === "MERGED" && (p.mergedAt ?? "") >= since)
          .sort((a, b) => (b.mergedAt ?? "").localeCompare(a.mergedAt ?? ""))
          .map((p) => structuredClone(p));
      },
      async mergePR(repo, n, opts) {
        const pr = self.prs.find((p) => p.repo === repo && p.number === n)!;
        if (opts.sha && opts.sha !== pr.headRefOid) throw new Error("Head branch was modified");
        self.writes.push(`merge ${repo}#${n}`);
        self.merges.push({ repo, n, subject: opts.subject ?? "" });
        pr.state = "MERGED";
        pr.mergedAt = self.clock().toISOString();
        pr.mergeCommitSubject = opts.subject ?? null;
        return { sha: "c".repeat(40) };
      },
      async deleteBranch(repo, branch) {
        self.writes.push(`delete-branch ${repo} ${branch}`);
      },
      async workflowExists(repo, file) {
        return self.workflows.has(`${repo}/${file}`);
      },
      async dispatchWorkflow(repo, file, _ref, inputs) {
        self.dispatches.push({ repo, file, inputs });
      },
      async updatePRBody(repo, n, body) {
        const pr = self.prs.find((p) => p.repo === repo && p.number === n)!;
        pr.body = body;
      },
    };
    return new Proxy(impl as GitHub, {
      get(t, k) {
        const v = (t as Record<string | symbol, unknown>)[k];
        if (typeof k === "string" && k !== "then" && k !== "blockedUntil") self.calls.push(k);
        if (v === undefined && typeof k === "string" && k !== "then") {
          return () => {
            throw new Error(`FakeGitHub.${k} not implemented`);
          };
        }
        return v;
      },
    });
  }
}

export function makePR(o: Partial<PullRequest> & { repo: string; number: number }): PullRequest {
  return {
    title: `PR ${o.number}`,
    body: "",
    state: "OPEN",
    isDraft: false,
    author: "bot",
    labels: [],
    isCrossRepository: false,
    baseRefName: "main",
    headRefName: `claude/pr-${o.number}`,
    headRefOid: "a".repeat(40),
    baseRefOid: "b".repeat(40),
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    checks: "SUCCESS",
    createdAt: new Date(Date.UTC(2026, 0, o.number)).toISOString(),
    mergedAt: null,
    mergeCommitSubject: null,
    closingIssues: [],
    url: `https://github.com/${o.repo}/pull/${o.number}`,
    ...o,
  } as PullRequest;
}

/** A runner whose runs end when the test says so. */
export class FakeRunner implements Runner {
  started: RunSpec[] = [];
  private pending = new Map<string, (r: RunResult) => void>();

  start(spec: RunSpec): RunHandle {
    this.started.push(spec);
    const events = new EventEmitter();
    const done = new Promise<RunResult>((resolve) => this.pending.set(spec.runId, resolve));
    return { runId: spec.runId, sessionId: spec.sessionId, pid: 1, done, events };
  }

  async stop(runId: string) {
    this.end(runId, { stopped: true });
  }

  isRunning(runId: string) {
    return this.pending.has(runId);
  }

  /** Ends a run with a final message (usually a fenced report) and lets handlers settle. */
  end(runId: string, r: Partial<RunResult> & { report?: Record<string, unknown> } = {}) {
    const resolve = this.pending.get(runId);
    if (!resolve) throw new Error(`run ${runId} is not running`);
    this.pending.delete(runId);
    const finalText = r.report ? "Done.\n\n```json\n" + JSON.stringify({ nightshift_report: 1, ...r.report }) + "\n```" : (r.finalText ?? null);
    resolve({
      exitCode: 0,
      isError: false,
      turns: 3,
      subtype: "success",
      usageLimited: null,
      pluginError: null,
      timedOut: false,
      stopped: false,
      ...r,
      finalText,
    } as RunResult);
  }

  last() {
    return this.started.at(-1)!;
  }
}

/** Fake worktree ops that make real temp dirs, so resume's existence check passes. */
export function fakeWorktrees() {
  const removed: string[] = [];
  const pulls: { checkout: string; result: { ok: boolean; moved: boolean; from?: string; to?: string; why?: string } }[] = [];
  return {
    removed,
    /** Results the next pulls return, in order; then ok and unmoved. */
    pulls,
    ops: {
      /** A folder where the real one would be, so session paths work; no git. */
      add: async (o: { runId: string; project: string; repo: string }) => {
        const p = path.join(sessionDirFor(o.project, o.runId), repoDirName(o.repo));
        fs.mkdirSync(p, { recursive: true });
        return { path: p, branch: null } as never;
      },
      remove: async (_checkout: string, wt: string) => {
        removed.push(wt);
        return { removed: true } as never;
      },
      removeSession: async (dir: string) => {
        removed.push(dir);
        return { removed: true, worktrees: [] } as never;
      },
      pull: async (checkout: string) => (pulls.shift()?.result ?? { ok: true, moved: false, checkout }) as never,
    },
  };
}

/** Lets pending promise chains (run handlers) finish. */
export async function settle(ms = 20) {
  await new Promise((r) => setTimeout(r, ms));
}
