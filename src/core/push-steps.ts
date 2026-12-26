import { type StepOut, strays, WRITING, DELETE_SHARED, REVERT_PUSHED } from "./engine-common.js";
import { type GitWorkspace, hasWorktree, aheadOfBase, remoteHead, removeGitWorkspace, unpushedNote, type CoAuthor, creditCoAuthor, type PushTry, pushBranch } from "./git-workspace.js";
import type { Step, PipelineConfig } from "./graph.js";
import { type CallTool, type ChangedRepo, openPrs, type WorkRepo, workRepos, type WatchState, watchPrs, closePrs } from "./item-prs.js";
import { needAccess, repoAccess, atLeast } from "./projects.js";
import { fillValue } from "./rules.js";
import { repeatable } from "./step-contract.js";
import { cant, marksOf } from "./step-errors.js";
import type { WorkRow } from "./store.js";
import type { Engine } from "./engine.js";

/** The built-in functions that publish an item's work: git-push, and opening, watching and closing its pull requests. One part of the engine (engine.ts), which it reaches as `e`. */
export class PushSteps {
  constructor(private readonly e: Engine) {}

  /** Pushes the branch an agent build made (the latest one, or the build step named in config.step), and the item's branch in every other repo it changed. */
  async gitPush(w: WorkRow, step: Step, g: PipelineConfig, sr: number): Promise<StepOut> {
    const from = (step.config as { step?: string } | undefined)?.step;
    const builds = g.steps.filter((s) => s.kind === "build" && (s.workspace?.type === "git" || s.mode === "agent") && (!from || s.id === from));
    // The worktree that's still there wins: a shared branch's earlier worktrees are removed after each push.
    const made = builds.map((s) => ({ s, ws: this.e.state(w.id, s.id).get<GitWorkspace>("ws") })).filter((x) => x.ws);
    const pick = made.find((x) => hasWorktree(x.ws!.dir)) ?? made[0];
    const ws = pick?.ws;
    const holder = pick?.s;
    const conn = ws && holder ? { connector: ws.connector ?? (holder.workspace as { connector: string } | undefined)?.connector } : undefined;
    if (!ws || !conn?.connector) throw cant("There's no git branch to push: an AI Work step with a git workspace has to run first");
    // The repo it started in, then the others its agents added. All are checked before any is pushed.
    const all = [ws, ...this.e.agents.extraTrees(w.id).filter((x) => x.dir !== ws.dir)].map((t) => ({ t, connector: t === ws ? conn.connector! : t.connector! }));
    const some: typeof all = [];
    for (const x of all) {
      // One made again only when a step needs it: there's nothing in it to push.
      if (x.t !== ws && !hasWorktree(x.t.dir)) continue;
      const ahead = await aheadOfBase(x.t);
      if (ahead !== 0) some.push(x);
    }
    const project = this.e.projectOf(w.pipeline);
    for (const x of some.length ? some : all.slice(0, 1)) needAccess(project, x.connector, x.t.repo, "push", "push a branch");
    const note = (x: { t: GitWorkspace }) => ({ repo: x.t.repo, branch: x.t.branch, dir: x.t.dir });
    // The AI work made no commit (you chose "Go on with no change"): there's nothing to push or open a pull request for.
    if (!some.length) {
      this.e.runs.noteInput(sr, { push: note(all[0]!) });
      return { kind: "end", note: `nothing to push: ${ws.branch} has no commits that ${ws.base} doesn't have, so this branch ends here`, result: { pushed: false, branch: ws.branch, base: ws.base } };
    }
    this.e.runs.noteInput(sr, { push: note(some[0]!), ...(some.length > 1 ? { also: some.slice(1).map(note) } : {}) });
    const pushed: { repo: string; branch: string; base: string; head: string }[] = [];
    const results = [];
    for (const x of some) {
      const r = await this.pushTree(w, step, x.t, x.connector, sr);
      // Saved at once: if a later repo's push fails, the step's next try knows this one is out.
      if (x.t === ws) this.e.state(w.id, holder!.id).set("ws", { ...ws, pushed: true });
      else this.e.agents.saveExtraTree(w.id, x.t.dir, { ...x.t, pushed: true });
      pushed.push({ repo: x.t.repo, branch: x.t.branch, base: x.t.base, head: r.head });
      results.push(r);
    }
    // Pushed by an earlier try of this step (or an earlier push) and unchanged since: still part of the change.
    for (const x of all) {
      if (some.includes(x)) continue;
      const head = x.t.pushed || x.t === ws ? await remoteHead(x.t.checkout, x.t.branch).catch(() => null) : null;
      if (head) pushed.push({ repo: x.t.repo, branch: x.t.branch, base: x.t.base, head });
    }
    pushed.sort((m, n) => all.findIndex((x) => x.t.repo === m.repo) - all.findIndex((x) => x.t.repo === n.repo));
    for (const x of all) {
      const extra = x.t !== ws;
      const out = some.includes(x) || !!x.t.pushed;
      // A repo it added and never changed: no branch on the remote, so its worktree just goes.
      if (!x.t.shared && (!extra || out)) continue;
      // A shared branch is freed for other items: the next step that needs it makes the worktree again, at the same place.
      const rm = await removeGitWorkspace(x.t);
      if (extra && !out && rm.removed) this.e.agents.saveExtraTree(w.id, x.t.dir, null);
      const what = out || !extra ? `let go of ${x.t.branch}${extra ? ` in ${x.t.repo}` : ""} (its worktree is removed until a later step needs it)` : `removed the worktree of ${x.t.repo}: nothing changed there`;
      this.e.store.event(w.id, "log", rm.removed ? `${step.name}: ${what}` : `${step.name}: kept the worktree ${x.t.dir}: ${rm.why}`);
      if (rm.unpushed) this.e.store.event(w.id, "log", `${step.name}: ${unpushedNote(rm, x.t)}`);
      if (rm.stopped) this.e.store.event(w.id, "log", `${step.name}: stopped ${strays(rm.stopped)} left running in ${x.t.dir}`);
    }
    // The fields are the first repo's that has a branch on the remote: the one it started in, unless only others changed.
    const main = pushed[0]!;
    return { kind: "output", output: "done", fields: { branch: main.branch, head: main.head, repo: main.repo, base: main.base, changed_repos: pushed }, result: results.length > 1 ? { ...results[0], changed_repos: pushed } : results[0] };
  }

  /** Pushes one worktree's branch, recording what cancelling the item would undo. */
  private async pushTree(w: WorkRow, step: Step, ws: GitWorkspace, connector: string, sr: number) {
    // Signed in as a GitHub App: commits stay yours, crediting the app's bot as co-author.
    const co = (await this.e.gateway.callAsOwner(connector, "co_author", {}, w.id, w.pipeline, sr).catch(() => null)) as CoAuthor | null;
    if (co?.name && co.email) {
      const c = await creditCoAuthor(ws, co);
      if (c.reworded) this.e.store.event(w.id, "log", `${step.name}: credited ${co.name} as co-author on ${c.reworded} commit${c.reworded === 1 ? "" : "s"}`);
      else if (c.skipped) this.e.store.event(w.id, "log", `${step.name}: didn't credit ${co.name} as co-author: ${c.skipped}`);
    }
    const st = this.e.state(w.id, WRITING + ":push");
    const key = `${ws.repo}@${ws.branch}`;
    const tried = st.get<PushTry>(key);
    const r = await pushBranch(ws, { ...(tried ? { tried } : {}), trying: (t) => st.set(key, t) }).catch((e) => {
      // Refused, so it isn't there. After an outage it may be: the next try compares.
      if (!marksOf(e).unavailable) st.del(key);
      throw e;
    });
    const mine = this.e.store.view(this.e.store.work(w.id)!).links.findIndex((l) => l.role === "branch" && l.ref === `${ws.repo}@${ws.branch}` && l.undo?.tool === DELETE_SHARED && !l.undone);
    if (r.created)
      // A branch it made: deleted on cancel only while nobody else has pushed to it since.
      this.e.undo.recordCreated(w.id, {
        connector: connector,
        ref: `${ws.repo}@${ws.branch}`,
        title: ws.branch,
        role: "branch",
        created: true,
        undo: { tool: DELETE_SHARED, input: { repo: ws.repo, branch: ws.branch, checkout: ws.checkout, head: r.head }, summary: `Delete branch ${ws.branch} in ${ws.repo}${ws.shared ? " (if nobody else pushed to it since)" : ""}` },
      });
    else if (mine >= 0 && r.from === (this.e.store.view(this.e.store.work(w.id)!).links[mine]!.undo!.input as { head?: string }).head)
      // Its own branch, still at its own last push: the delete covers these commits too.
      this.e.store.setLinkUndoInput(w.id, mine, { ...(this.e.store.view(this.e.store.work(w.id)!).links[mine]!.undo!.input as object), head: r.head });
    else if (ws.shared && r.from && r.from !== r.head)
      // Commits added to a branch another item made: kept when it's cancelled, unless you choose Revert my commits.
      this.e.undo.recordCreated(w.id, {
        connector: connector,
        ref: `${ws.repo}@${ws.branch}:${r.from.slice(0, 12)}..${r.head.slice(0, 12)}`,
        title: `Commits pushed to ${ws.branch}`,
        role: "commits",
        created: true,
        undo: { tool: REVERT_PUSHED, input: { repo: ws.repo, branch: ws.branch, base: ws.base, checkout: ws.checkout, from: r.from, to: r.head }, summary: `Revert the commits it pushed to ${ws.branch}`, optional: true },
      });
    st.del(key);
    this.e.store.event(w.id, "log", `${step.name}: pushed ${ws.branch}${ws.step ? ` in ${ws.repo}` : ""} at ${r.head.slice(0, 12)}${r.merged ? ` (merged what others pushed to it first)` : ""}`);
    return r;
  }

  /** Calls code connections as this step, on any of the project's repos. */
  private codeHost(w: WorkRow, step: Step, sr: number, access: "read" | "write", signal: AbortSignal): CallTool {
    return (connector, tool, input) =>
      this.e.making(w, step.id, connector, tool, input, () => this.e.gateway.call({ worker: { id: step.id, name: step.name, grants: [{ connector, access }] }, workId: w.id, pipeline: w.pipeline, stepRun: sr, repeatable: repeatable(step), signal }, connector, tool, input));
  }

  /** The connection a repo comes from: its project's entry, else the one the item came from. */
  private connectorOfRepo(w: WorkRow, repo: string): string {
    return this.e.projectOf(w.pipeline)?.workspace?.repos.find((r) => r.repo.toLowerCase() === repo.toLowerCase())?.connector ?? w.origin_connector;
  }

  /** Opens a pull request in each repo the item changed (git-push's changed_repos), the one it started in last. */
  async openItemPrs(w: WorkRow, step: Step, sr: number, signal: AbortSignal): Promise<StepOut> {
    const f = this.e.itemFields(w);
    const list = Array.isArray(f.changed_repos) && f.changed_repos.length ? f.changed_repos : f.branch && f.repo ? [{ repo: f.repo, branch: f.branch, base: f.base }] : [];
    const changed: ChangedRepo[] = (list as { repo?: unknown; branch?: unknown; base?: unknown }[])
      .filter((c) => c && typeof c.repo === "string" && typeof c.branch === "string")
      .map((c) => ({ connector: this.connectorOfRepo(w, c.repo as string), repo: c.repo as string, branch: c.branch as string, ...(typeof c.base === "string" && c.base ? { base: c.base } : {}) }));
    if (!changed.length) throw cant("There's no pushed branch to open a pull request from: a git-push step has to run first");
    const project = this.e.projectOf(w.pipeline);
    // All are checked before any is opened.
    for (const c of changed) needAccess(project, c.connector, c.repo, "pr", "open a pull request");
    const inp = fillValue(step.input ?? {}, this.e.env(w).path) as { title?: unknown; body?: unknown; draft?: unknown; closes?: unknown };
    const title = String(inp.title ?? "").trim().slice(0, 256);
    if (!title) throw cant("Open pull requests has no title: its title came out empty");
    this.e.runs.noteInput(sr, { open: changed.map(({ repo, branch, base }) => ({ repo, branch, base })), title });
    const prs = await openPrs({
      changed,
      title,
      // The host takes 65,536 characters; room is left for the lines added below it.
      body: String(inp.body ?? "").slice(0, 59_000),
      draft: inp.draft === true || inp.draft === "true",
      ...(inp.closes ? { closes: String(inp.closes) } : {}),
      call: this.codeHost(w, step, sr, "write", signal),
      opened: (connector, input, result) => this.e.recordResult(w, connector, "create_pr", input, result),
      mayMerge: (connector, repo) => {
        const a = repoAccess(project, connector, repo);
        return !project?.workspace || (!!a && atLeast(a, "merge"));
      },
      log: (text) => this.e.store.event(w.id, "log", `${step.name}: ${text}`),
    });
    const main = prs.at(-1)!;
    const result = { prs: prs.map(({ connector: _, ...p }) => p), pr: main.ref, pr_url: main.url, pr_count: prs.length, pr_list: prs.map((p) => p.url).join(", ") };
    return { kind: "output", output: "done", fields: result, result };
  }

  /** The repos work on a shared branch may have touched, from a step's `branch` and `repo` (the item's own when left out). */
  private workReposOf(w: WorkRow, inp: { repo?: unknown; branch?: unknown }): WorkRepo[] {
    const repo = String(inp.repo ?? "").trim() || ((this.e.itemFields(w).data as { repo?: string } | undefined)?.repo ?? "");
    if (!repo) throw cant("Say which repo the work started in");
    return workRepos(this.e.projectOf(w.pipeline), { connector: this.connectorOfRepo(w, repo), repo }, String(inp.branch).trim());
  }

  /** Follows all the item's pull requests as one: its result is the one to act on now (see item-prs.ts). */
  async watchItemPrs(w: WorkRow, step: Step, sr: number, signal: AbortSignal): Promise<StepOut> {
    const inp = fillValue(step.input ?? {}, this.e.env(w).path) as { repo?: unknown; branch?: unknown; pr?: unknown };
    const opened = this.e.itemFields(w).prs as { repo: string; ref: string; branch: string }[] | undefined;
    const named = !!String(inp.branch ?? "").trim();
    if (!named && !opened?.length) throw cant("There are no pull requests to watch: set the branch they're from, or put an Open pull requests step before it");
    const repos = named ? this.workReposOf(w, inp) : opened!.map((p, i) => ({ connector: this.connectorOfRepo(w, p.repo), repo: p.repo, branch: p.branch, home: i === opened!.length - 1 }));
    const st = this.e.state(w.id, step.id);
    let state = st.get<WatchState>("prs");
    if (!state && !named) state = { prs: repos.map((r, i) => ({ connector: r.connector, repo: r.repo, ref: opened![i]!.ref, home: r.home })), merged: [] };
    const r = await watchPrs({ repos, find: named, call: this.codeHost(w, step, sr, "read", signal), now: this.e.clock(), ...(state ? { state } : {}), ...(inp.pr ? { seed: String(inp.pr) } : {}) });
    const news = r.state.merged.filter((x) => !state?.merged.includes(x));
    st.set("prs", r.state);
    if (news.length && r.result.count > 1) this.e.store.event(w.id, "log", `${step.name}: ${r.result.progress}`);
    return this.e.afterCall(w, step, r.result, null);
  }

  /** Closes the pull requests of work on a shared branch, in every repo it touched, and deletes its branches. */
  async closeItemPrs(w: WorkRow, step: Step, sr: number, signal: AbortSignal): Promise<StepOut> {
    const inp = fillValue(step.input ?? {}, this.e.env(w).path) as { repo?: unknown; branch?: unknown; comment?: unknown; deleteBranches?: unknown };
    if (!String(inp.branch ?? "").trim()) throw cant("Close the pull requests has no branch: it came out empty");
    const repos = this.workReposOf(w, inp);
    this.e.runs.noteInput(sr, { close: repos.map(({ repo, branch }) => ({ repo, branch })) });
    const result = await closePrs({ repos, ...(inp.comment ? { comment: String(inp.comment) } : {}), deleteBranches: inp.deleteBranches === true, call: this.codeHost(w, step, sr, "write", signal) });
    return { kind: "output", output: "done", result };
  }
}
