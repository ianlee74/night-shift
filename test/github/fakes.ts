import type { Comment, GitHub, Issue, IssueEvent, Permission, PullRequest, Review } from "../../src/github/client.js";

/**
 * In-memory GitHub for tests, adapted from Night Shift 1's (legacy/test/fakes.ts). Only what the
 * connector and workers use; anything else throws. Nothing here reaches the network.
 */
export class FakeGitHub {
  issues = new Map<string, Issue>();
  comments = new Map<string, Comment[]>();
  events = new Map<string, IssueEvent[]>();
  prs: PullRequest[] = [];
  reviews = new Map<string, Review[]>();
  files = new Map<string, string>();
  perms = new Map<string, Permission>();
  writes: string[] = [];
  merges: { repo: string; n: number; subject: string }[] = [];
  private nextId = 1000;
  private nextNumber = 500;
  clock: () => Date = () => new Date();
  /** What blockedUntil() reports: set it to act as if GitHub rate-limited us. */
  blocked: Date | null = null;
  /** Whether listOpenPRsIn({comments}) carries comments (false: as if a PR had too many). */
  listingCarriesComments = true;
  /** Fields every PR opened through createPR starts with (e.g. a review decision). */
  prDefaults: Partial<PullRequest> = {};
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
      body: `Body of ${number}`,
      author: "reporter",
      ...o,
    };
    this.issues.set(`${repo}#${number}`, i);
    return i;
  }

  addPR(o: Partial<PullRequest> & { repo: string; number: number }): PullRequest {
    const pr = makePR(o);
    this.prs.push(pr);
    return pr;
  }

  /** Adds a comment as `user` at `at` (defaults: the bot, now). */
  comment(repo: string, n: number, body: string, user = this.login, at = this.clock()): Comment {
    const c: Comment = { id: this.nextId++, body, created_at: at.toISOString(), updated_at: at.toISOString(), user };
    const k = `${repo}#${n}`;
    this.comments.set(k, [...(this.comments.get(k) ?? []), c]);
    return c;
  }

  bodies(repo: string, n: number): string[] {
    return (this.comments.get(`${repo}#${n}`) ?? []).map((c) => c.body);
  }

  private pr(repo: string, n: number) {
    return this.prs.find((p) => p.repo === repo && p.number === n);
  }

  /** An issue, or a PR's issue view (as GitHub's issues API gives it). */
  private issue(repo: string, n: number): Issue {
    const i = this.issues.get(`${repo}#${n}`);
    if (i) return i;
    const p = this.pr(repo, n);
    if (p) {
      return {
        repo,
        number: n,
        title: p.title,
        state: p.state === "OPEN" ? "open" : "closed",
        created_at: p.createdAt,
        closed_at: null,
        labels: p.labels,
        assignees: [],
        url: p.url,
        body: p.body,
        author: p.author,
        isPR: true,
      };
    }
    throw new Error(`no issue ${repo}#${n}`);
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
        return { full_name: repo, default_branch: "main", private: false, permissions: { admin: true, push: true, pull: true } };
      },
      async fileText(repo, p, ref) {
        return self.files.get(`${repo}@${ref}:${p}`) ?? null;
      },
      async listIssues(repo, o) {
        return [...self.issues.values()]
          .filter((i) => i.repo === repo && (o?.state === "all" || i.state === (o?.state ?? "open")) && (!o?.label || i.labels.includes(o.label)))
          .map((i) => structuredClone(i));
      },
      async searchIssues(query, repo) {
        // Understands label:"x" / label:x, -label:..., no:label, no:assignee; other qualifiers are ignored.
        const terms = query.match(/-?[a-z]+:(?:"[^"]*"|\S+)/g) ?? [];
        return [...self.issues.values()]
          .filter((i) => {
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
          })
          .map((i) => structuredClone(i));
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
      async updateComment(_repo, id, body) {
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
        const pr = self.pr(repo, n);
        if (pr) pr.labels = [...new Set([...pr.labels, ...labels])];
      },
      async removeLabel(repo, n, label) {
        self.writes.push(`label- ${repo}#${n} ${label}`);
        const i = self.issues.get(`${repo}#${n}`);
        if (i) i.labels = i.labels.filter((l) => l !== label);
        const pr = self.pr(repo, n);
        if (pr) pr.labels = pr.labels.filter((l) => l !== label);
      },
      async addAssignees(repo, n, logins) {
        self.writes.push(`assign ${repo}#${n} ${logins.join(",")}`);
        const i = self.issue(repo, n);
        i.assignees = [...new Set([...i.assignees, ...logins])];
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
        self.writes.push(`close ${repo}#${n}`);
        self.issue(repo, n).state = "closed";
      },
      async permission(_repo, login) {
        return self.perms.get(login) ?? "none";
      },
      async listOpenPRs(repo) {
        return self.prs.filter((p) => p.repo === repo && p.state === "OPEN").map((p) => structuredClone(p));
      },
      async listOpenPRsIn(repos, o) {
        return repos.flatMap((repo) =>
          self.prs
            .filter((p) => p.repo === repo && p.state === "OPEN")
            .map((p) => (o?.comments && self.listingCarriesComments ? { ...structuredClone(p), comments: structuredClone(self.comments.get(`${repo}#${p.number}`) ?? []) } : structuredClone(p))),
        );
      },
      async getPR(repo, n) {
        const pr = self.pr(repo, n);
        if (!pr) throw new Error(`no PR ${repo}#${n}`);
        return structuredClone(pr);
      },
      async findPR(repo, head) {
        const pr = self.prs.find((p) => p.repo === repo && p.headRefName === head && p.state === "OPEN");
        return pr ? structuredClone(pr) : null;
      },
      async createPR(repo, o) {
        self.writes.push(`pr ${repo} ${o.head}->${o.base}`);
        const number = self.nextNumber++;
        const pr = self.addPR({ repo, number, title: o.title, body: o.body, headRefName: o.head, baseRefName: o.base, isDraft: !!o.draft, author: self.login, ...self.prDefaults });
        return { number, url: pr.url };
      },
      async createIssue(repo, o) {
        self.writes.push(`issue ${repo} ${o.title}`);
        return structuredClone(self.addIssue(repo, self.nextNumber++, { title: o.title, body: o.body, labels: o.labels ?? [], author: self.login }));
      },
      async listReviews(repo, n) {
        return structuredClone(self.reviews.get(`${repo}#${n}`) ?? []);
      },
      async submitReview(repo, n, o) {
        self.writes.push(`review ${repo}#${n} ${o.event}`);
        const k = `${repo}#${n}`;
        self.reviews.set(k, [...(self.reviews.get(k) ?? []), { id: self.nextId++, user: self.login, state: o.event === "APPROVE" ? "APPROVED" : "COMMENTED", body: o.body ?? "", submitted_at: self.clock().toISOString() }]);
        const pr = self.pr(repo, n);
        if (pr && o.event === "APPROVE") pr.reviewDecision = "APPROVED";
      },
      async mergePR(repo, n, opts) {
        const pr = self.pr(repo, n)!;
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
      async reopenIssue(repo, n) {
        self.writes.push(`reopen ${repo}#${n}`);
        self.issue(repo, n).state = "open";
      },
      async closePR(repo, n) {
        self.writes.push(`close-pr ${repo}#${n}`);
        self.pr(repo, n)!.state = "CLOSED";
      },
      async deleteComment(repo, id) {
        self.writes.push(`delete-comment ${id}`);
        for (const [k, list] of self.comments) if (k.startsWith(`${repo}#`)) self.comments.set(k, list.filter((c) => c.id !== id));
      },
      async updatePRBody(repo, n, body) {
        self.pr(repo, n)!.body = body;
      },
    };
    return new Proxy(impl as GitHub, {
      get(t, k) {
        const v = (t as unknown as Record<string | symbol, unknown>)[k];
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
    headRefName: `nightshift/pr-${o.number}`,
    headRefOid: "a".repeat(40),
    baseRefOid: "b".repeat(40),
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    checks: "SUCCESS",
    reviewDecision: null,
    createdAt: new Date(Date.UTC(2026, 0, o.number)).toISOString(),
    mergedAt: null,
    mergeCommitSubject: null,
    closingIssues: [],
    url: `https://github.com/${o.repo}/pull/${o.number}`,
    ...o,
  } as PullRequest;
}
