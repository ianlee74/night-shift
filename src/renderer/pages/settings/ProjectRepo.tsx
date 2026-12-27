import { Field } from "../../components";
import { rove } from "../../roving";
import { cls, since, useNav } from "../../lib";
import type { Workspace } from "../../../shared/workspace";
import { ACCESS, type Connector, type Pick, type Project, type Worktree, clean, repoKey } from "./project-model";

/** The boundary's side panel for one repo (`repo` is its key): how far steps may go in it, its checkout, and its open worktrees. */

export function RepoPanel(props: { repo: string; p: Project; ws: Workspace; set(w: Partial<Workspace>): void; byId(id: string): Connector | undefined; worktrees: Worktree[]; onPick(p: Pick): void }) {
  const { ws, set } = props;
  const nav = useNav();
  const i = ws.repos.findIndex((r) => repoKey(r) === props.repo);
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
        <input className="mono" value={r.path ?? ""} placeholder="e.g. C:\Code\my-repo" onChange={(e) => put({ path: e.target.value })} data-testid="repo-path" />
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
