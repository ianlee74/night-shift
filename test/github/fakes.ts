import { GitHubError, type Comment, type LabelEvent, type GitHub, type Issue, type IssueRelation, type Permission, type PullRequest, type Review } from "../../src/github/client.js";

import { priorityOf, type Priority } from "../../src/shared/priority.js";

/**
 * In-memory GitHub for tests, adapted from Night Shift 1's. Only what the
 * connector and workers use; anything else throws. Nothing here reaches the network.
 */
export class FakeGitHub {
  issues = new Map<string, Issue>();
  comments = new Map<string, Comment[]>();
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
  /** The app's slug when it plays a GitHub App sign-in (its bot co-authors commits). */
  app: string | null = null;
  /** Fields every PR opened through createPR starts with (e.g. a review decision). */
  prDefaults: Partial<PullRequest> = {};
  /** Every search query sent. */
  searches: string[] = [];
  /** Searches say they were cut off (the 300 cap or a timed-out search). */
  searchIncomplete = false;
  /** Each repo's issue types; a repo not here has none. */
  issueTypes = new Map<string, { name: string; description: string }[]>();
  /** Checks by commit or branch name, for commitChecks; a ref not here has none. */
  commitChecks = new Map<string, { sha: string; state: string | null; checks: { name: string; status: string; conclusion: string | null; url: string | null }[] }>();
  /** enablePullRequestAutoMerge fails with this message (e.g. GitHub's "not allowed" text). */
  autoMergeError: string | null = null;
  /** updateBranch reports a conflict for these PRs (`repo#n`). */
  updateConflicts = new Set<string>();
  /** Links between issues, each from the one the other is a parent of, blocks or is related to. */
  links: { relation: IssueRelation; from: string; to: string }[] = [];
  /** Linking to this issue fails. */
  failLink: string | null = null;
  /** Every call made through asGitHub(), by method name. */
  calls: string[] = [];
  /** GitHub's Priority field by node id (`n<repo>#<number>`): set with setPriority. */
  priorities = new Map<string, Priority>();
  /** issuePriorities throws. */
  failPriorities = false;
  setPriority(repo: string, number: number, name: string, position?: number) {
    this.issues.get(`${repo}#${number}`)!.node_id = `n${repo}#${number}`;
    this.priorities.set(`n${repo}#${number}`, priorityOf(name, position));
  }
  /** Repos that are private (the others are public). */
  privateRepos = new Set<string>();
  /** `labeled` events by issue, oldest first. addLabels adds one by the signed-in login (or `labelActor`). */
  events = new Map<string, LabelEvent[]>();
  /** The last edit of an issue's text. */
  edits = new Map<string, { editedAt: string; editor: string }>();
  /** Every edit and rename of an issue, oldest first. */
  editLog = new Map<string, { at: string; by: string }[]>();
  /** Where branches are, when not at their pull request's head (`repo@branch`; null: gone). */
  heads = new Map<string, string | null>();
  /** Who the next addLabels calls are, in the events. Left out: the signed-in login. */
  labelActor: string | null = null;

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
      association: "OWNER",
      updated_at: new Date(Date.UTC(2026, 0, number)).toISOString(),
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

  /** Adds a comment as `user` at `at` (defaults: the bot, now), with the commenter's association (default OWNER). */
  comment(repo: string, n: number, body: string, user = this.login, at = this.clock(), association = "OWNER"): Comment {
    const c: Comment = { id: this.nextId++, body, created_at: at.toISOString(), updated_at: at.toISOString(), user, association };
    const k = `${repo}#${n}`;
    this.comments.set(k, [...(this.comments.get(k) ?? []), c]);
    return c;
  }

  /** Someone adds a label: a `labeled` event by `by` at `at`. */
  label(repo: string, n: number, label: string, by: string, at = this.clock()) {
    const k = `${repo}#${n}`;
    const i = this.issues.get(k);
    if (i) {
      i.labels = [...new Set([...i.labels, label])];
      i.updated_at = at.toISOString();
    }
    const pr = this.pr(repo, n);
    if (pr) pr.labels = [...new Set([...pr.labels, label])];
    this.events.set(k, [...(this.events.get(k) ?? []), { label, by, at: at.toISOString() }]);
  }

  /** Someone edits an issue's body (and so its updated_at). */
  edit(repo: string, n: number, body: string, by: string, at = this.clock()) {
    const k = `${repo}#${n}`;
    const i = this.issues.get(k)!;
    i.body = body;
    i.updated_at = at.toISOString();
    this.edits.set(k, { editedAt: at.toISOString(), editor: by });
    this.editLog.set(k, [...(this.editLog.get(k) ?? []), { at: at.toISOString(), by }]);
  }

  /** Someone gives an issue another title. */
  rename(repo: string, n: number, title: string, by: string, at = this.clock()) {
    this.edit(repo, n, this.issues.get(`${repo}#${n}`)!.body ?? "", by, at);
    this.issues.get(`${repo}#${n}`)!.title = title;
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
        association: "OWNER",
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
      async coAuthor() {
        return self.app ? { name: `${self.app}[bot]`, email: `41+${self.app}[bot]@users.noreply.github.com` } : null;
      },
      async repo(repo) {
        return { full_name: repo, default_branch: "main", private: self.privateRepos.has(repo), permissions: { admin: true, push: true, pull: true } };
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
        // Understands repo:, org:, is:issue/pr, is:open/closed, label:"x" / label:x, -label:..., no:label,
        // no:assignee; other qualifiers are ignored. Each query is recorded in `searches`.
        self.searches.push(query);
        const terms = query.match(/-?[a-z]+:(?:"[^"]*"|\S+)/g) ?? [];
        const repos = terms.filter((t) => t.startsWith("repo:")).map((t) => t.slice(5).toLowerCase());
        const orgs = terms.filter((t) => t.startsWith("org:") || t.startsWith("user:")).map((t) => t.slice(t.indexOf(":") + 1).toLowerCase());
        const found = [...self.issues.values()]
          .filter((i) => {
            if (repo && i.repo !== repo) return false;
            if (repos.length && !repos.includes(i.repo.toLowerCase())) return false;
            if (orgs.length && !orgs.includes(i.repo.slice(0, i.repo.indexOf("/")).toLowerCase())) return false;
            for (const t of terms) {
              const neg = t.startsWith("-");
              const [k, ...rest] = t.replace(/^-/, "").split(":");
              const v = rest.join(":").replace(/^"|"$/g, "");
              let hit = true;
              if (k === "label") hit = v.split(",").some((x) => i.labels.includes(x));
              else if (k === "no" && v === "label") hit = i.labels.length === 0;
              else if (k === "no" && v === "assignee") hit = i.assignees.length === 0;
              else if (k === "is" && (v === "open" || v === "closed")) hit = i.state === v;
              else if (k === "is" && v === "issue") hit = !i.isPR;
              else if (k === "is" && v === "pr") hit = !!i.isPR;
              else continue;
              if (hit === neg) return false;
            }
            return true;
          })
          .map((i) => structuredClone(i));
        return Object.assign(found, { complete: !self.searchIncomplete });
      },
      async issuePriorities(ids) {
        if (self.failPriorities) throw new Error("no access");
        return new Map(ids.map((id) => [id, self.priorities.get(id) ?? null]));
      },
      async listLabels(repo) {
        const names = new Set([...self.issues.values()].filter((i) => i.repo === repo).flatMap((i) => i.labels));
        return [...names].sort().map((name) => ({ name, color: "ededed", description: "" }));
      },
      async listIssueTypes(repo) {
        return structuredClone(self.issueTypes.get(repo) ?? []);
      },
      async setIssueType(repo, n, type) {
        const i = self.issue(repo, n);
        if (type !== null && !(self.issueTypes.get(repo) ?? []).some((t) => t.name === type)) throw new GitHubError(`GitHub 422 for PATCH /repos/${repo}/issues/${n}`, 422);
        self.writes.push(`type ${repo}#${n} ${type}`);
        i.type = type;
        return structuredClone(i);
      },
      async issueLinks(repo, n, relation) {
        const me = `${repo}#${n}`;
        const other: Record<IssueRelation, string> = { parent: "child", blocked_by: "blocks", related: "related" };
        return self.links
          .flatMap((l) => [...(l.from === me ? [{ relation: l.relation as string, ref: l.to }] : []), ...(l.to === me ? [{ relation: other[l.relation], ref: l.from }] : [])])
          .filter((l) => !relation || l.relation === relation)
          .map((l) => {
            const i = self.issues.get(l.ref)!;
            return { relation: l.relation, repo: i.repo, number: i.number, title: i.title, state: i.state, url: i.url };
          });
      },
      async linkIssues(relation, from, to, replaceParent) {
        const [a, b] = [`${from.repo}#${from.number}`, `${to.repo}#${to.number}`];
        if (b === self.failLink) throw new GitHubError("GitHub 422: Validation failed", 422);
        self.writes.push(`link ${a} ${relation} ${b}`);
        if (relation === "parent" && self.links.some((l) => l.relation === "parent" && l.from === a)) {
          if (!replaceParent) throw new GitHubError("GitHub 422: Sub-issue may only have one parent", 422);
          self.links = self.links.filter((l) => !(l.relation === "parent" && l.from === a));
        }
        self.links.push({ relation, from: a, to: b });
      },
      async unlinkIssues(relation, from, to) {
        const [a, b] = [`${from.repo}#${from.number}`, `${to.repo}#${to.number}`];
        self.writes.push(`unlink ${a} ${relation} ${b}`);
        self.links = self.links.filter((l) => !(l.relation === relation && l.from === a && l.to === b));
      },
      async accountRepos() {
        return [...new Set([...self.issues.values()].map((i) => i.repo))].sort().map((repo) => ({ repo, private: false, defaultBranch: "main" }));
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
      async addLabels(repo, n, labels) {
        self.writes.push(`label+ ${repo}#${n} ${labels.join(",")}`);
        const had = self.issues.get(`${repo}#${n}`)?.labels ?? self.pr(repo, n)?.labels ?? [];
        for (const l of labels) if (!had.includes(l)) self.events.set(`${repo}#${n}`, [...(self.events.get(`${repo}#${n}`) ?? []), { label: l, by: self.labelActor ?? self.login, at: self.clock().toISOString() }]);
        const touched = self.issues.get(`${repo}#${n}`);
        if (touched) touched.updated_at = self.clock().toISOString();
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
      async updateIssue(repo, n, o) {
        self.writes.push(`update ${repo}#${n}${o.title !== undefined ? " title" : ""}${o.body !== undefined ? " body" : ""}`);
        const i = self.issue(repo, n);
        if (o.title !== undefined) i.title = o.title;
        if (o.body !== undefined) i.body = o.body;
        return { ...i };
      },
      async closeIssue(repo, n) {
        self.writes.push(`close ${repo}#${n}`);
        self.issue(repo, n).state = "closed";
      },
      async permission(_repo, login) {
        return self.perms.get(login) ?? "none";
      },
      async labelEvents(repo, n) {
        const last = new Map<string, LabelEvent>();
        for (const e of self.events.get(`${repo}#${n}`) ?? []) last.set(e.label, e);
        return [...last.values()].filter((e) => self.issue(repo, n).labels.includes(e.label));
      },
      async lastEdit(repo, n) {
        const e = self.edits.get(`${repo}#${n}`);
        return { editedAt: e?.editedAt ?? null, editor: e?.editor ?? null };
      },
      async editsSince(repo, n, since) {
        const k = `${repo}#${n}`;
        const e = self.edits.get(k);
        return (self.editLog.get(k) ?? (e ? [{ at: e.editedAt, by: e.editor }] : [])).filter((x) => Date.parse(x.at) > since);
      },
      async listOpenPRs(repo) {
        return self.prs.filter((p) => p.repo === repo && p.state === "OPEN").map((p) => structuredClone(p));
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
        return structuredClone(self.addIssue(repo, self.nextNumber++, { title: o.title, body: o.body, labels: o.labels ?? [], author: self.login, type: o.type ?? null }));
      },
      async listReviews(repo, n) {
        return structuredClone(self.reviews.get(`${repo}#${n}`) ?? []);
      },
      async submitReview(repo, n, o) {
        self.writes.push(`review ${repo}#${n} ${o.event}`);
        const k = `${repo}#${n}`;
        self.reviews.set(k, [...(self.reviews.get(k) ?? []), { id: self.nextId++, user: self.login, state: o.event === "APPROVE" ? "APPROVED" : "COMMENTED", body: o.body ?? "", submitted_at: self.clock().toISOString(), association: "OWNER" }]);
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
      async markReady(repo, n) {
        self.writes.push(`ready ${repo}#${n}`);
        self.pr(repo, n)!.isDraft = false;
      },
      async setAutoMerge(repo, n, on, method) {
        if (on && self.autoMergeError) throw new GitHubError(`GitHub GraphQL: ${self.autoMergeError}`, 400);
        self.writes.push(`auto-merge ${repo}#${n} ${on ? (method ?? "merge") : "off"}`);
        self.pr(repo, n)!.autoMerge = on;
      },
      async updateBranch(repo, n) {
        if (self.updateConflicts.has(`${repo}#${n}`)) return { updated: false, conflict: true };
        self.writes.push(`update-branch ${repo}#${n}`);
        const pr = self.pr(repo, n)!;
        pr.mergeStateStatus = "CLEAN";
        return { updated: true, conflict: false };
      },
      async commitChecks(repo, ref) {
        const c = self.commitChecks.get(`${repo}@${ref}`);
        return structuredClone(c ?? { sha: "d".repeat(40), state: null, checks: [] });
      },
      async branchHead(repo, branch) {
        const k = `${repo}@${branch}`;
        return self.heads.has(k) ? self.heads.get(k)! : (self.prs.findLast((p) => p.repo === repo && p.headRefName === branch && !p.isCrossRepository)?.headRefOid ?? null);
      },
      async deleteBranch(repo, branch) {
        self.writes.push(`delete-branch ${repo} ${branch}`);
      },
      async ensureBranch(repo, branch) {
        self.writes.push(`ensure-branch ${repo} ${branch}`);
      },
      async putFile(repo, path, branch) {
        self.writes.push(`put-file ${repo} ${branch} ${path}`);
      },
      async reopenIssue(repo, n) {
        self.writes.push(`reopen ${repo}#${n}`);
        self.issue(repo, n).state = "open";
      },
      async closePR(repo, n) {
        self.writes.push(`close-pr ${repo}#${n}`);
        self.pr(repo, n)!.state = "CLOSED";
      },
      async minimizeComment(repo, id) {
        for (const [k, list] of self.comments) {
          if (!k.startsWith(`${repo}#`)) continue;
          const c = list.find((x) => x.id === id);
          if (c) {
            self.writes.push(`minimize-comment ${id}`);
            c.minimized = true;
            return true;
          }
        }
        return false;
      },
      async deleteComment(repo, id) {
        self.writes.push(`delete-comment ${id}`);
        for (const [k, list] of self.comments) if (k.startsWith(`${repo}#`)) self.comments.set(k, list.filter((c) => c.id !== id));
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
    autoMerge: false,
    mergeCommitSha: null,
    closingIssues: [],
    url: `https://github.com/${o.repo}/pull/${o.number}`,
    ...o,
  } as PullRequest;
}
