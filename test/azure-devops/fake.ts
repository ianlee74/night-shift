/**
 * An in-memory Azure DevOps organization behind `fetch`, for the connector's tests. It answers the
 * REST calls the connector makes (paths and bodies as Microsoft documents them for api-version
 * 7.1) and records every call, so tests check both what the connector did and what it sent.
 * WIQL is understood only as far as the connector writes it: project, state lists and tags.
 */

export interface FakeWI {
  id: number;
  project: string;
  type: string;
  title: string;
  description: string;
  /** A Bug's Repro Steps. */
  repro?: string;
  state: string;
  tags: string[];
  assignedTo?: string;
  createdBy: string;
  created: string;
  comments: { id: number; text: string; by: string; at: string }[];
  /** Raised by each change of a field. */
  changes?: number;
  /** Its links, as Azure DevOps keeps them: one on each side. */
  relations: { rel: string; url: string; attributes?: { name: string } }[];
}

export interface FakePR {
  id: number;
  project: string;
  repo: string;
  title: string;
  description: string;
  status: "active" | "completed" | "abandoned";
  isDraft: boolean;
  createdBy: string;
  source: string;
  target: string;
  head: string;
  mergeStatus: string;
  reviewers: { id: string; uniqueName: string; vote: number; isRequired?: boolean }[];
  labels: string[];
  created: string;
  closed?: string;
  fork?: boolean;
  threads: { id: number; comments: { id: number; content: string; by: string; at: string; commentType: string }[] }[];
  workItems: number[];
  evaluations: { status: string; isBlocking?: boolean }[];
}

const STATES: Record<string, { name: string; category: string }[]> = {
  Issue: [
    { name: "To Do", category: "Proposed" },
    { name: "Doing", category: "InProgress" },
    { name: "Done", category: "Completed" },
  ],
  Bug: [
    { name: "New", category: "Proposed" },
    { name: "Active", category: "InProgress" },
    { name: "Resolved", category: "Resolved" },
    { name: "Closed", category: "Completed" },
    { name: "Removed", category: "Removed" },
  ],
};

export class FakeAzureDevOps {
  readonly calls: { method: string; path: string; query: Record<string, string>; body?: any; auth: string }[] = [];
  readonly wiqls: string[] = [];
  readonly items: FakeWI[] = [];
  readonly prs: FakePR[] = [];
  readonly repos = [
    { project: "Game", projectId: "p-game", name: "App", defaultBranch: "refs/heads/main", visibility: "private" },
    { project: "Game", projectId: "p-game", name: "Lib", defaultBranch: "refs/heads/main", visibility: "private" },
    { project: "Other", projectId: "p-other", name: "Thing", defaultBranch: "refs/heads/master", visibility: "public" },
  ];
  readonly branches = new Map<string, string>([["Game/App:feature", "abc123"]]);
  readonly tags: Record<string, string[]> = { Game: ["bug", "backlog"] };
  me = { id: "me-id", account: "bot@example.com" };
  private nextId = 100;
  /** Per project, the work item types its process has (unset: Issue and Bug). */
  typesByProject: Record<string, { name: string; description?: string; isDisabled?: boolean; states?: { name: string; category: string }[] }[]> = {};
  /** Projects whose work item types answer 403. */
  failTypes = new Set<string>();
  /** Answers 429 with this Retry-After (seconds) to the next call. */
  throttle: number | null = null;

  addItem(id: number, o: Partial<FakeWI> = {}): FakeWI {
    const w: FakeWI = { id, project: "Game", type: "Issue", title: `Item ${id}`, description: `<div>Body of ${id}</div>`, state: "To Do", tags: [], createdBy: "reporter@example.com", created: `2026-01-${String(id).padStart(2, "0")}T00:00:00Z`, comments: [], relations: [], ...o };
    this.items.push(w);
    return w;
  }

  addPR(id: number, o: Partial<FakePR> = {}): FakePR {
    const p: FakePR = {
      id,
      project: "Game",
      repo: "App",
      title: `PR ${id}`,
      description: `About ${id}`,
      status: "active",
      isDraft: false,
      createdBy: "dev@example.com",
      source: `refs/heads/feature-${id}`,
      target: "refs/heads/main",
      head: `sha${id}`,
      mergeStatus: "succeeded",
      reviewers: [],
      labels: [],
      created: `2026-02-${String(id).padStart(2, "0")}T00:00:00Z`,
      threads: [],
      workItems: [],
      evaluations: [],
      ...o,
    };
    this.prs.push(p);
    return p;
  }

  writes() {
    return this.calls.filter((c) => c.method !== "GET" && !c.path.endsWith("/wiql") && !c.path.endsWith("/workitemsbatch"));
  }

  private wiJson(w: FakeWI, expand?: string) {
    return {
      id: w.id,
      rev: w.relations.length + 1 + (w.changes ?? 0),
      ...(expand === "relations" && w.relations.length ? { relations: w.relations } : {}),
      fields: {
        "System.TeamProject": w.project,
        "System.WorkItemType": w.type,
        "System.Title": w.title,
        "System.Description": w.description,
        ...(w.repro !== undefined ? { "Microsoft.VSTS.TCM.ReproSteps": w.repro } : {}),
        "System.State": w.state,
        "System.Tags": w.tags.join("; "),
        ...(w.assignedTo ? { "System.AssignedTo": { uniqueName: w.assignedTo, displayName: w.assignedTo } } : {}),
        "System.CreatedBy": { uniqueName: w.createdBy, displayName: w.createdBy },
        "System.CreatedDate": w.created,
      },
      _links: { html: { href: `https://dev.azure.com/org/${w.project}/_workitems/edit/${w.id}` } },
    };
  }

  private prJson(p: FakePR) {
    const repo = this.repos.find((r) => r.project === p.project && r.name === p.repo)!;
    return {
      pullRequestId: p.id,
      repository: { name: p.repo, project: { name: p.project, id: repo.projectId } },
      title: p.title,
      description: p.description,
      status: p.status,
      isDraft: p.isDraft,
      createdBy: { uniqueName: p.createdBy },
      sourceRefName: p.source,
      targetRefName: p.target,
      ...(p.fork ? { forkSource: { name: p.source } } : {}),
      lastMergeSourceCommit: { commitId: p.head },
      ...(p.status === "completed" ? { lastMergeCommit: { commitId: `merge-${p.id}` } } : {}),
      mergeStatus: p.mergeStatus,
      reviewers: p.reviewers,
      labels: p.labels.map((name) => ({ name, active: true })),
      creationDate: p.created,
      ...(p.closed ? { closedDate: p.closed } : {}),
    };
  }

  /** The project's closed state names (Completed and Removed). */
  private closed() {
    return Object.values(STATES)
      .flat()
      .filter((s) => s.category === "Completed" || s.category === "Removed")
      .map((s) => s.name);
  }

  private runWiql(q: string): number[] {
    this.wiqls.push(q);
    const project = /\[System\.TeamProject\] = '([^']+)'/.exec(q)?.[1];
    const state = /\[System\.State\] (NOT IN|IN) \(([^)]*)\)/.exec(q);
    const states = state ? [...state[2]!.matchAll(/'([^']*)'/g)].map((m) => m[1]!) : null;
    const anyTags = [...q.matchAll(/\(([^()]*\[System\.Tags\] CONTAINS[^()]*)\)/g)].map((g) => [...g[1]!.matchAll(/CONTAINS '([^']*)'/g)].map((m) => m[1]!));
    return this.items
      .filter((w) => !project || w.project === project)
      .filter((w) => !states || (state![1] === "IN") === states.includes(w.state))
      .filter((w) => anyTags.every((group) => group.some((t) => w.tags.includes(t))))
      .sort((a, b) => a.created.localeCompare(b.created))
      .map((w) => w.id);
  }

  private repoOf(project: string, name: string) {
    const r = this.repos.find((x) => x.project === project && x.name === name);
    if (!r) throw { status: 404, message: `TF401019: The Git repository with name ${name} does not exist.` };
    return r;
  }

  private pr(project: string, repo: string, id: number) {
    const p = this.prs.find((x) => x.project === project && x.repo === repo && x.id === id);
    if (!p) throw { status: 404, message: `TF401180: The requested pull request was not found.` };
    return p;
  }

  private wi(id: number) {
    const w = this.items.find((x) => x.id === id);
    if (!w) throw { status: 404, message: `TF401232: Work item ${id} does not exist.` };
    return w;
  }

  private patch(w: FakeWI, ops: { op: string; path: string; value?: any }[]) {
    for (const o of ops) {
      if (o.path === "/rev") {
        if (o.value !== w.relations.length + 1 + (w.changes ?? 0)) throw { status: 412, message: "The work item changed." };
        continue;
      }
      if (o.path.startsWith("/relations/")) {
        this.patchRelation(w, o);
        continue;
      }
      const field = o.path.replace("/fields/", "");
      w.changes = (w.changes ?? 0) + 1;
      const v = o.value;
      if (field === "System.Title") w.title = v;
      else if (field === "System.Description") w.description = v;
      else if (field === "Microsoft.VSTS.TCM.ReproSteps") w.repro = v;
      else if (field === "System.State") w.state = v;
      else if (field === "System.WorkItemType") w.type = v;
      else if (field === "System.Tags")
        w.tags = String(v)
          .split(";")
          .map((t) => t.trim())
          .filter(Boolean);
      else if (field === "System.AssignedTo") w.assignedTo = v || undefined;
    }
  }

  private patchRelation(w: FakeWI, o: { op: string; path: string; value?: any }) {
    const url = (id: number) => `https://dev.azure.com/org/_apis/wit/workItems/${id}`;
    const flip = (rel: string) => (rel.endsWith("-Forward") ? rel.replace("-Forward", "-Reverse") : rel.replace("-Reverse", "-Forward"));
    if (o.op === "remove") {
      const [gone] = w.relations.splice(Number(o.path.split("/").at(-1)), 1);
      const other = this.wi(Number(gone!.url.split("/").at(-1)));
      other.relations = other.relations.filter((r) => !(r.rel === flip(gone!.rel) && r.url === url(w.id)));
      return;
    }
    const PARENT = "System.LinkTypes.Hierarchy-Reverse";
    if (o.value.rel === PARENT && w.relations.some((r) => r.rel === PARENT)) throw { status: 400, message: "TF201036: only one Parent link" };
    w.relations.push({ rel: o.value.rel, url: o.value.url });
    this.wi(Number(o.value.url.split("/").at(-1))).relations.push({ rel: flip(o.value.rel), url: url(w.id) });
  }

  private route(method: string, path: string, q: Record<string, string>, body: any): any {
    const seg = path.split("/").map(decodeURIComponent);
    // seg[0] "" seg[1] "org" ...
    const rest = seg.slice(2);
    const at = rest.join("/");
    let m: RegExpExecArray | null;
    if (at === "_apis/connectionData") return { authenticatedUser: { id: this.me.id, providerDisplayName: "Bot", properties: { Account: { $value: this.me.account } } } };
    if (at === "_apis/git/repositories") return { value: this.repos.map((r) => ({ name: r.name, project: { name: r.project, id: r.projectId, visibility: r.visibility }, defaultBranch: r.defaultBranch })) };
    if ((m = /^_apis\/wit\/workitems\/(\d+)$/i.exec(at))) {
      const w = this.wi(Number(m[1]));
      if (method === "PATCH") this.patch(w, body);
      return this.wiJson(w, q.$expand);
    }
    if (at === "_apis/wit/workitemsbatch") return { value: (body.ids as number[]).map((id) => this.items.find((w) => w.id === id)).filter(Boolean).map((w) => this.wiJson(w!)) };
    const project = rest[0]!;
    const sub = rest.slice(1).join("/");
    if (sub === "_apis/wit/wiql") return { workItems: this.runWiql(body.query).slice(0, Number(q.$top ?? 20000)).map((id) => ({ id })) };
    if (sub === "_apis/wit/workitemtypes" && this.failTypes.has(project)) throw { status: 403, message: "TF400813: not authorized" };
    if (sub === "_apis/wit/workitemtypes" && this.typesByProject[project]) return { value: this.typesByProject[project]!.map((t) => ({ ...t, states: t.states ?? STATES[t.name] ?? [] })) };
    if (sub === "_apis/wit/workitemtypes") return { value: Object.entries(STATES).map(([name, states]) => ({ name, states })) };
    if ((m = /^_apis\/wit\/workitemtypes\/([^/]+)\/states$/.exec(sub))) return { value: STATES[m[1]!] ?? [] };
    if (sub === "_apis/wit/tags") return { value: (this.tags[project] ?? []).map((name) => ({ name })) };
    if ((m = /^_apis\/wit\/workitems\/\$(.+)$/i.exec(sub)) && method === "POST") {
      const w = this.addItem(this.nextId++, { project, type: m[1]!, tags: [], created: "2026-03-01T00:00:00Z", createdBy: this.me.account, description: "" });
      this.patch(w, body);
      return this.wiJson(w);
    }
    if ((m = /^_apis\/wit\/workItems\/(\d+)\/comments(?:\/(\d+))?$/i.exec(sub))) {
      const w = this.wi(Number(m[1]));
      if (method === "POST") {
        const c = { id: this.nextId++, text: body.text, by: this.me.account, at: "2026-03-02T00:00:00Z" };
        w.comments.push(c);
        return { id: c.id, text: c.text };
      }
      if (method === "DELETE") {
        w.comments = w.comments.filter((c) => c.id !== Number(m![2]));
        return null;
      }
      return { comments: w.comments.map((c) => ({ id: c.id, text: c.text, createdBy: { uniqueName: c.by }, createdDate: c.at })) };
    }
    if (sub === "_apis/policy/evaluations") {
      const id = Number(/\/(\d+)$/.exec(q.artifactId ?? "")?.[1]);
      const p = this.prs.find((x) => x.project === project && x.id === id);
      return { value: (p?.evaluations ?? []).map((e) => ({ status: e.status, configuration: { isBlocking: e.isBlocking !== false, isEnabled: true } })) };
    }
    if ((m = /^_apis\/git\/repositories\/([^/]+)(.*)$/.exec(sub))) {
      const repo = this.repoOf(project, m[1]!);
      const tail = m[2]!;
      if (!tail) return { name: repo.name, project: { name: repo.project, id: repo.projectId, visibility: repo.visibility }, defaultBranch: repo.defaultBranch };
      if (tail === "/items") {
        if (q.path === "/README.md") return { path: q.path, content: `readme at ${q["versionDescriptor.version"]}` };
        throw { status: 404, message: "not found" };
      }
      if (tail === "/refs" && method === "GET") {
        const b = (q.filter ?? "").replace(/^heads\//, "");
        const sha = this.branches.get(`${project}/${repo.name}:${b}`);
        return { value: sha ? [{ name: `refs/heads/${b}`, objectId: sha }] : [] };
      }
      if (tail === "/refs" && method === "POST") {
        for (const u of body) if (/^0+$/.test(u.newObjectId)) this.branches.delete(`${project}/${repo.name}:${String(u.name).replace("refs/heads/", "")}`);
        return { value: body.map(() => ({ success: true })) };
      }
      if (tail === "/pullrequests" && method === "GET") {
        const status = q["searchCriteria.status"] ?? "active";
        const src = q["searchCriteria.sourceRefName"];
        return { value: this.prs.filter((p) => p.project === project && p.repo === repo.name && (status === "all" || p.status === status) && (!src || p.source === src)).map((p) => this.prJson(p)) };
      }
      if (tail === "/pullrequests" && method === "POST") {
        const p = this.addPR(this.nextId++, { project, repo: repo.name, title: body.title, description: body.description, source: body.sourceRefName, target: body.targetRefName, isDraft: body.isDraft, createdBy: this.me.account });
        return this.prJson(p);
      }
      if ((m = /^\/pullrequests\/(\d+)(.*)$/i.exec(tail))) {
        const p = this.pr(project, repo.name, Number(m[1]));
        const more = m[2]!;
        if (!more) {
          if (method === "PATCH") {
            if (body.title !== undefined) p.title = body.title;
            if (body.description !== undefined) p.description = body.description;
            if (body.status === "abandoned") p.status = "abandoned";
            if (body.status === "completed") {
              if (body.lastMergeSourceCommit?.commitId !== p.head) throw { status: 409, message: "The pull request's source changed." };
              p.status = "completed";
              p.closed = "2026-03-03T00:00:00Z";
            }
          }
          return this.prJson(p);
        }
        if (more === "/workitems") return { value: p.workItems.map((id) => ({ id: String(id) })) };
        if (more === "/threads" && method === "POST") {
          const t = { id: this.nextId++, comments: [{ id: 1, content: body.comments[0].content, by: this.me.account, at: "2026-03-02T00:00:00Z", commentType: "text" }] };
          p.threads.push(t);
          return { id: t.id, comments: [{ id: 1 }] };
        }
        if (more === "/threads") return { value: p.threads.map((t) => ({ id: t.id, comments: t.comments.map((c) => ({ id: c.id, content: c.content, author: { uniqueName: c.by }, publishedDate: c.at, commentType: c.commentType })) })) };
        if ((m = /^\/threads\/(\d+)\/comments\/(\d+)$/.exec(more)) && method === "DELETE") {
          const t = p.threads.find((x) => x.id === Number(m![1]));
          if (t) t.comments = t.comments.filter((c) => c.id !== Number(m![2]));
          return null;
        }
        if (more === "/labels" && method === "POST") {
          p.labels.push(body.name);
          return { name: body.name };
        }
        if ((m = /^\/labels\/(.+)$/.exec(more)) && method === "DELETE") {
          p.labels = p.labels.filter((l) => l !== decodeURIComponent(m![1]!));
          return null;
        }
        if ((m = /^\/reviewers\/(.+)$/.exec(more)) && method === "PUT") {
          const r = p.reviewers.find((x) => x.id === m![1]);
          if (r) r.vote = body.vote;
          else p.reviewers.push({ id: m[1]!, uniqueName: this.me.account, vote: body.vote });
          return {};
        }
      }
    }
    throw { status: 404, message: `fake: no route for ${method} ${path}` };
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const query = Object.fromEntries(url.searchParams);
    const body = init?.body ? (String((init.headers as Record<string, string>)?.["content-type"] ?? "").includes("json") ? JSON.parse(String(init.body)) : String(init.body)) : undefined;
    if (url.host === "login.microsoftonline.com") return new Response(JSON.stringify({ access_token: "entra-token", expires_in: 3600 }), { status: 200 });
    const auth = String((init?.headers as Record<string, string>)?.authorization ?? "");
    this.calls.push({ method, path: url.pathname, query, body, auth });
    if (this.throttle !== null) {
      const s = this.throttle;
      this.throttle = null;
      return new Response("slow down", { status: 429, headers: { "retry-after": String(s) } });
    }
    try {
      const out = this.route(method, url.pathname, query, body);
      return new Response(out === null ? "" : JSON.stringify(out), { status: 200 });
    } catch (e: any) {
      if (e && typeof e.status === "number") return new Response(JSON.stringify({ message: e.message }), { status: e.status });
      throw e;
    }
  };
}
