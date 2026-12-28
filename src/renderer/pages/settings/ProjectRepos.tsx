import { useMemo, useState } from "react";
import { useCall } from "../../lib";
import type { Workspace } from "../../../shared/workspace";
import { UsedByPipelines } from "./UsedByPipelines";
import { matches, type Project, type Connector, type RepoChoices, type Pick, CONFIG, withRepo } from "./project-model";

/** A code host's repos, ticked for the project. */

/** A code connection (GitHub, Azure DevOps) in a project: tick the repos its pipelines may use. */
export function CodeHostRepos(props: { p: Project; c: Connector; ws: Workspace; set(w: Partial<Workspace>): void; onPick(p: Pick): void }) {
  const { c, ws, set } = props;
  const choices = useCall<RepoChoices>("project.repo-choices", { connector: c.id }, CONFIG);
  const [filter, setFilter] = useState("");
  // Repos unticked here stay listed, so a typed one can be ticked again.
  const [dropped, setDropped] = useState<string[]>([]);
  const conn = choices.data?.connections.find((x) => x.connector === c.id);
  const mine = ws.repos.filter((r) => r.connector === c.id);
  const ticked = (repo: string) => mine.some((r) => r.repo.toLowerCase() === repo.toLowerCase());
  const q = filter.trim().toLowerCase();
  // The project's own first (also ones typed in or not listed), then the rest the account can reach.
  const rows = useMemo(
    () => [
      ...mine.map((r) => ({ repo: r.repo, private: conn?.repos.find((x) => x.repo.toLowerCase() === r.repo.toLowerCase())?.private, path: r.path })),
      ...dropped.filter((d) => !ticked(d) && !conn?.repos.some((x) => x.repo.toLowerCase() === d.toLowerCase())).map((repo) => ({ repo, private: undefined, path: undefined })),
      ...(conn?.repos ?? []).filter((r) => !ticked(r.repo)),
    ],
    [ws.repos, conn, dropped],
  );
  const shown = rows.filter((r) => !q || r.repo.toLowerCase().includes(q));
  const LIMIT = 60;
  const typed = matches(conn?.host, filter.trim()) && !rows.some((r) => r.repo.toLowerCase() === q);
  const tick = (repo: string, yes: boolean) => {
    if (yes) {
      const hit = conn?.repos.find((x) => x.repo.toLowerCase() === repo.toLowerCase());
      const known = choices.data?.known[repo.toLowerCase()];
      set({ repos: withRepo(ws, { connector: c.id, repo: hit?.repo ?? repo, path: hit?.path ?? known?.path, defaultBranch: known?.defaultBranch }) });
    } else {
      setDropped((d) => [...d, repo]);
      const repos = ws.repos.filter((r) => !(r.connector === c.id && r.repo.toLowerCase() === repo.toLowerCase()));
      // The connection stays in the project when its last repo goes.
      set({ repos, ...(repos.some((r) => r.connector === c.id) || ws.connectors.includes(c.id) ? {} : { connectors: [...ws.connectors, c.id] }) });
    }
  };
  return (
    <div className="pj-panel">
      <div>
        <span className="mono small dim">connection in {props.p.name}</span>
        <h2 className="pj-panel-title">{c.name}</h2>
        <span className="small dim">{c.type}</span>
      </div>
      <p className="small dim">
        Tick the repos this project's pipelines may use. They reach only these, each as far as its access says (pick its tile under Code to change that, its local checkout or its base
        branch). {mine.length ? "" : "With none ticked, every step and trigger on this connection fails."}
      </p>
      <UsedByPipelines connector={c.id} project={props.p.id} />
      <h3 className="pj-sub">
        Repos in {props.p.name} ({mine.length})
      </h3>
      <input className="mono" aria-label="Filter repos" placeholder={`Filter, or type any ${conn?.host?.repoHint ?? "owner/name"}`} value={filter} onChange={(e) => setFilter(e.target.value)} data-testid="gh-repo-filter" />
      {typed && (
        <button className="link small" style={{ alignSelf: "start" }} onClick={() => (tick(filter.trim(), true), setFilter(""))}>
          + Add {filter.trim()}
        </button>
      )}
      <ul className="pj-checks" aria-label="Repos">
        {shown.slice(0, LIMIT).map((r) => (
          <li key={r.repo}>
            <label className="toggle">
              <input type="checkbox" checked={ticked(r.repo)} onChange={(e) => tick(r.repo, e.target.checked)} data-testid={`gh-repo-${r.repo}`} />
              <span className="mono">{r.repo}</span>
              <span className="small dim">
                {r.private === undefined ? "" : r.private ? "private" : "public"}
                {r.path ? ` · ${r.path}` : ""}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <span className="small dim">
        {choices.loading && !choices.data
          ? "Asking which repos the account can reach…"
          : conn?.error
            ? `Couldn't list the account's repos (${conn.error}). You can still type ${conn.host?.repoHint ?? "owner/name"}.`
            : shown.length > LIMIT
              ? `${shown.length - LIMIT} more: filter to find them.`
              : !shown.length
                ? "No repos match."
                : `${(conn?.repos ?? []).filter((r) => !ticked(r.repo)).length} more this account can reach.`}
      </span>
      <div className="row">
        <button
          className="danger"
          onClick={() => (set({ repos: ws.repos.filter((r) => r.connector !== c.id), connectors: ws.connectors.filter((x) => x !== c.id) }), props.onPick({ kind: "worktrees" }))}
        >
          Take out of project
        </button>
      </div>
      {mine.length > 0 && <span className="small dim">Taking it out takes its repos out too.</span>}
    </div>
  );
}
