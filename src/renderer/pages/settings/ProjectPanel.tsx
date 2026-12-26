import { Field } from "../../components";
import { rove } from "../../roving";
import { cls, since, useNav } from "../../lib";
import type { Workspace } from "../../../shared/workspace";
import { ACCESS, type Project, type Connector, type Worktree, type Pick, type Account, repoKey, clean } from "./project-model";
import { CodeHostRepos } from "./ProjectRepos";
import { Worktrees } from "./ProjectWorktrees";
import { Variables } from "./ProjectVariables";
import { Shell } from "./ProjectShell";

/** A project's settings: the side panel for what is picked in the boundary. */

export function Panel(props: { pick: Pick; p: Project; ws: Workspace; accounts: Account[]; set(w: Partial<Workspace>): void; byId(id: string): Connector | undefined; isHost(type?: string): boolean; worktrees: Worktree[]; onPick(p: Pick): void }) {
  const { pick, ws, set } = props;
  const nav = useNav();
  if (pick.kind === "repo") {
    const i = ws.repos.findIndex((r) => repoKey(r) === pick.key);
    const r = ws.repos[i];
    if (!r) return <p className="dim small">Pick something in the boundary.</p>;
    const c = props.byId(r.connector);
    const put = (patch: Partial<Workspace["repos"][number]>) => set({ repos: ws.repos.map((x, j) => (j === i ? clean({ ...x, ...patch }) : x)) });
    const open = props.worktrees.filter((t) => t.repo.toLowerCase() === r.repo.toLowerCase());
    return (
      <div className="pj-panel">
        <div>
          <span className="mono small dim">repo in {props.p.name}</span>
          <h2 className="mono pj-panel-title">{r.repo}</h2>
          <span className="small dim">via {c?.name ?? r.connector}</span>
        </div>
        <div>
          <span className="small dim">How far steps may go</span>
          <div className="set-seg pj-seg" role="radiogroup" aria-label="How far steps may go" onKeyDown={(e) => rove(e, "radio", true)}>
            {ACCESS.map((a) => (
              <button key={a.id} role="radio" aria-checked={r.access === a.id} tabIndex={r.access === a.id ? 0 : -1} onClick={() => set({ repos: ws.repos.map((x, j) => (j === i ? { ...x, access: a.id } : x)) })}>
                {a.label}
              </button>
            ))}
          </div>
          <span className="small dim">Each includes the ones before. Read: no worktrees. The base branch is never pushed to.</span>
        </div>
        <Field label="Local checkout" help="Where the repo is checked out on this computer. Worktrees are made from it and it's never changed. Without it, steps can't work on the code.">
          <input className="mono" value={r.path ?? ""} placeholder="e.g. C:\\Code\\my-repo" onChange={(e) => put({ path: e.target.value })} data-testid="repo-path" />
        </Field>
        <Field label="Base branch" help="Work starts from it and pull requests go to it. Empty: the repo's default branch on its host.">
          <input className="mono" value={r.defaultBranch ?? ""} placeholder="the repo's default" onChange={(e) => put({ defaultBranch: e.target.value })} />
        </Field>
        <Field label="Run after making a worktree" help="A setup command for this repo, used instead of the project's. Empty: the project's runs when work starts in this repo, and nothing when an agent adds it to work that started in another.">
          <input className="mono" value={r.setup ?? ""} placeholder="e.g. npm ci" onChange={(e) => put({ setup: e.target.value })} data-testid="repo-setup" />
        </Field>
        {i === 0 && ws.repos.length > 1 && <span className="small dim">The first repo is the one steps use when they name none.</span>}
        {i > 0 && (
          <button className="link small" style={{ alignSelf: "start" }} onClick={() => set({ repos: [r, ...ws.repos.filter((_, j) => j !== i)] })}>
            Make it the repo steps use when they name none
          </button>
        )}
        <div>
          <h3 className="pj-sub">Open worktrees</h3>
          {open.length ? (
            <ul className="pj-wts">
              {open.map((t) => (
                <li key={`${t.workId}-${t.step}`}>
                  <span className="mono">{t.branch}</span>
                  <span className={cls("small", t.stage === "failed" ? "bad" : t.stage === "needs_you" ? "pj-warn" : "pj-ok")}>{t.stage.replace("_", " ")}</span>
                  <span className="small dim">
                    <button className="link" onClick={() => nav.go("work", { id: String(t.workId) })}>
                      {t.title}
                    </button>{" "}
                    · {since(t.since)} ago
                  </span>
                  <span className="small dim mono pj-path">{t.dir}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="small dim">None open.</p>
          )}
        </div>
        <div className="row">
          <button className="danger" onClick={() => (set({ repos: ws.repos.filter((_, j) => j !== i) }), props.onPick({ kind: "worktrees" }))}>
            Take out of project
          </button>
        </div>
      </div>
    );
  }
  if (pick.kind === "folder") {
    const f = ws.folders[pick.i];
    if (!f) return <p className="dim small">Pick something in the boundary.</p>;
    return (
      <div className="pj-panel">
        <div>
          <span className="mono small dim">folder in {props.p.name}</span>
          <h2 className="mono pj-panel-title">{f.path}</h2>
        </div>
        <div className="set-seg" role="radiogroup" aria-label="Access" onKeyDown={(e) => rove(e, "radio", true)}>
          <button role="radio" aria-checked={!f.write} tabIndex={f.write ? -1 : 0} onClick={() => set({ folders: ws.folders.map((x, j) => (j === pick.i ? { ...x, write: false } : x)) })}>
            Read only
          </button>
          <button role="radio" aria-checked={f.write} tabIndex={f.write ? 0 : -1} onClick={() => set({ folders: ws.folders.map((x, j) => (j === pick.i ? { ...x, write: true } : x)) })}>
            Read and write
          </button>
        </div>
        <span className="small dim">Agent runs are given it. Read only: their file tools can't change it.</span>
        <div className="row">
          <button className="danger" onClick={() => (set({ folders: ws.folders.filter((_, j) => j !== pick.i) }), props.onPick({ kind: "worktrees" }))}>
            Take out of project
          </button>
        </div>
      </div>
    );
  }
  if (pick.kind === "connector") {
    const c = props.byId(pick.id);
    if (c && props.isHost(c.type)) return <CodeHostRepos key={c.id} p={props.p} c={c} ws={ws} set={set} onPick={props.onPick} />;
    const viaRepo = ws.repos.some((r) => r.connector === pick.id);
    return (
      <div className="pj-panel">
        <div>
          <span className="mono small dim">connection in {props.p.name}</span>
          <h2 className="pj-panel-title">{c?.name ?? pick.id}</h2>
          <span className="small dim">{c?.type ?? "This connection doesn't exist any more."}</span>
        </div>
        <p className="small dim">
          {viaRepo
            ? "In because of its repos. Its pipelines reach only the repos in this project, each as far as its access says."
            : "Its pipelines may use it: triggers, steps and AI tools. A pipeline that uses a connection outside its project can't start, and says why."}
        </p>
        {!viaRepo && (
          <div className="row">
            <button className="danger" onClick={() => (set({ connectors: ws.connectors.filter((x) => x !== pick.id) }), props.onPick({ kind: "worktrees" }))}>
              Take out of project
            </button>
          </div>
        )}
      </div>
    );
  }
  if (pick.kind === "provider") {
    const a = props.accounts.find((x) => x.id === pick.id);
    return (
      <div className="pj-panel">
        <div>
          <span className="mono small dim">account in {props.p.name}</span>
          <h2 className="pj-panel-title">{a?.name ?? pick.id}</h2>
          <span className="small dim">{a?.type ?? "This account doesn't exist any more."}</span>
        </div>
        <p className="small dim">
          Its work may use only the accounts listed here. A job whose chain (Settings → AI) names none of them uses these, each with its default model. When they're all paused or over budget, work waits; it never moves to an account outside the project.
        </p>
        <div className="row">
          <button className="danger" onClick={() => (set({ providers: (ws.providers ?? []).filter((x) => x !== pick.id) }), props.onPick({ kind: "worktrees" }))}>
            Take out of project
          </button>
        </div>
      </div>
    );
  }
  if (pick.kind === "variables") return <Variables p={props.p} ws={ws} set={set} />;
  if (pick.kind === "shell") return <Shell ws={ws} set={set} />;
  return <Worktrees p={props.p} ws={ws} set={set} />;
}
