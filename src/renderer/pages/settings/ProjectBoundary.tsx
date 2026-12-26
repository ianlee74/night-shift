import { useState } from "react";
import { SuggestInput } from "../../components";
import { cls, useCall } from "../../lib";
import type { Access, Workspace } from "../../../shared/workspace";
import { matches, ACCESS, ACCESS_SAYS, type Connector, type RepoChoices, type Worktree, type Pick, CONFIG, short, type Account, services, type NewRepo, withRepo, repoKey } from "./project-model";

/** A project's settings: what its boundary reaches, as cards. */

function Level({ access }: { access: Access }) {
  const n = ACCESS.findIndex((a) => a.id === access);
  return (
    <span className="pj-lvl" aria-hidden="true">
      {ACCESS.map((a, i) => (
        <i key={a.id} className={i === 0 ? "f" : i <= n ? "w" : ""} />
      ))}
    </span>
  );
}

/** Picks a repo a code connection's account can reach (or any repo name typed in), with its known checkout. */
function RepoAdder(props: { github: Connector[]; taken: Workspace["repos"]; onAdd(r: { connector: string; repo: string; path?: string; defaultBranch?: string }): void }) {
  const choices = useCall<RepoChoices>("project.repo-choices", {}, CONFIG);
  const [connector, setConnector] = useState(props.github[0]?.id ?? "");
  const [text, setText] = useState("");
  const conn = choices.data?.connections.find((c) => c.connector === connector);
  const free = (conn?.repos ?? []).filter((r) => !props.taken.some((x) => x.connector === connector && x.repo.toLowerCase() === r.repo.toLowerCase()));
  const valid = matches(conn?.host, text.trim());
  const add = () => {
    const repo = text.trim();
    const hit = conn?.repos.find((r) => r.repo.toLowerCase() === repo.toLowerCase());
    const known = choices.data?.known[repo.toLowerCase()];
    props.onAdd({ connector, repo: hit?.repo ?? repo, path: hit?.path ?? known?.path, defaultBranch: known?.defaultBranch });
  };
  return (
    <form
      className="col pj-adder"
      style={{ gap: 6 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) add();
      }}
    >
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        {props.github.length > 1 && (
          <select aria-label="Code connection" value={connector} onChange={(e) => setConnector(e.target.value)}>
            {props.github.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        <SuggestInput
          className="mono grow"
          aria-label="Repo to add"
          placeholder={conn?.host?.repoHint ?? "owner/name"}
          value={text}
          onChange={(e) => setText(e.target.value)}
          offers={free.map((r) => ({ value: r.repo, hint: `${r.private ? "private" : "public"}${r.path ? ` · ${r.path}` : ""}` }))}
          onPick={setText}
          autoFocus
          data-testid="repo-add"
        />
        <button type="submit" disabled={!valid}>
          Add
        </button>
      </div>
      <span className="small dim">
        {choices.loading && !choices.data
          ? "Asking which repos the account can reach…"
          : conn?.error
            ? `Couldn't list the account's repos (${conn.error}). You can still type ${conn.host?.repoHint ?? "owner/name"}.`
            : `${free.length} more repo${free.length === 1 ? "" : "s"} this account can reach. Type to search, or type any ${conn?.host?.repoHint ?? "owner/name"}.`}
      </span>
    </form>
  );
}

export function Boundary(props: { ws: Workspace; connectors: Connector[]; accounts: Account[]; isHost(type?: string): boolean; worktrees: Worktree[]; pick: Pick; onPick(p: Pick): void; set(w: Partial<Workspace>): void }) {
  const { ws, connectors } = props;
  const [adding, setAdding] = useState<null | "repo" | "folder" | "connector" | "provider">(null);
  const [text, setText] = useState("");
  const on = (p: Pick) => JSON.stringify(p) === JSON.stringify(props.pick);
  const isHost = props.isHost;
  const github = connectors.filter((c) => isHost(c.type));
  const inProject = services(ws);
  const outsideConnectors = connectors.filter((c) => !inProject.includes(c.id));
  const bringRepo = (r: NewRepo) => {
    props.set({ repos: withRepo(ws, r) });
    props.onPick({ kind: "repo", key: repoKey(r) });
  };
  const bringConnector = (id: string) => {
    props.set({ connectors: [...ws.connectors, id] });
    props.onPick({ kind: "connector", id });
  };
  const envCount = Object.keys(ws.env).length;
  const listed = ws.providers ?? [];
  const outsideAccounts = props.accounts.filter((a) => !listed.includes(a.id));
  const bringAccount = (id: string) => {
    props.set({ providers: [...listed, id] });
    props.onPick({ kind: "provider", id });
  };

  return (
    <>
      <div className="pj-bound" aria-label="Project boundary">
        <span className="pj-bound-label mono small">project boundary</span>
        <span className="pj-legend small dim">
          <span className="pj-lvl" aria-hidden="true">
            <i className="f" />
          </span>
          read
          <span className="pj-lvl" aria-hidden="true">
            <i className="w" />
          </span>
          write / push
        </span>

        <div className="pj-group">
          <div className="pj-group-head">
            <h3 className="cap">Code</h3>
            <span className="small dim">git repos · steps work in worktrees</span>
            <span className="grow" />
            <button className="link" onClick={() => setAdding(adding === "repo" ? null : "repo")} disabled={!github.length} title={github.length ? undefined : "Add a GitHub or Azure DevOps connection first, in Settings → Connectors"}>
              + Repo
            </button>
          </div>
          {adding === "repo" && <RepoAdder github={github} taken={ws.repos} onAdd={(r) => (bringRepo(r), setAdding(null))} />}
          <div className="pj-tiles">
            {ws.repos.map((r) => {
              const open = props.worktrees.filter((t) => t.repo.toLowerCase() === r.repo.toLowerCase()).length;
              return (
                <button key={repoKey(r)} className={cls("pj-tile", on({ kind: "repo", key: repoKey(r) }) && "on")} aria-pressed={on({ kind: "repo", key: repoKey(r) })} onClick={() => props.onPick({ kind: "repo", key: repoKey(r) })}>
                  <span className="mono">{short(r.repo)}</span>
                  <span className="small dim mono">{r.path ? `${r.path} · ${r.defaultBranch ?? "default branch"}` : "no local checkout set"}</span>
                  <span className="small dim pj-tile-line">
                    <Level access={r.access} />
                    {ACCESS_SAYS[r.access]}
                  </span>
                  <span className={cls("small", open ? "pj-warn" : "dim")}>{open ? `${open} worktree${open === 1 ? "" : "s"} open` : "no worktrees open"}</span>
                </button>
              );
            })}
            {!ws.repos.length && <span className="small dim">No repos: its steps can't work on code.</span>}
          </div>
        </div>

        <div className="pj-group">
          <div className="pj-group-head">
            <h3 className="cap">Folders</h3>
            <span className="small dim">given to agent runs in place, never copied</span>
            <span className="grow" />
            <button className="link" onClick={() => setAdding(adding === "folder" ? null : "folder")}>
              + Folder
            </button>
          </div>
          {adding === "folder" && (
            <form
              className="row pj-adder"
              onSubmit={(e) => {
                e.preventDefault();
                if (!text.trim()) return;
                props.set({ folders: [...ws.folders, { path: text.trim(), write: false }] });
                props.onPick({ kind: "folder", i: ws.folders.length });
                setText("");
                setAdding(null);
              }}
            >
              <input className="mono grow" autoFocus aria-label="Folder's full path" placeholder="e.g. D:\Art\my-game" value={text} onChange={(e) => setText(e.target.value)} />
              <button className="primary">Add</button>
            </form>
          )}
          <div className="pj-tiles">
            {ws.folders.map((f, i) => (
              <button key={`${f.path}-${i}`} className={cls("pj-tile", on({ kind: "folder", i }) && "on")} aria-pressed={on({ kind: "folder", i })} onClick={() => props.onPick({ kind: "folder", i })}>
                <span className="mono">{f.path}</span>
                <span className="small dim pj-tile-line">
                  <span className="pj-lvl" aria-hidden="true">
                    <i className="f" />
                    <i className={f.write ? "w" : ""} />
                  </span>
                  {f.write ? "read and write" : "read only"}
                </span>
              </button>
            ))}
            {!ws.folders.length && <span className="small dim">No folders.</span>}
          </div>
        </div>

        <div className="pj-group">
          <div className="pj-group-head">
            <h3 className="cap">Services</h3>
            <span className="small dim">connections its pipelines may use</span>
            <span className="grow" />
            <button className="link" onClick={() => setAdding(adding === "connector" ? null : "connector")} disabled={!outsideConnectors.length}>
              + Connection
            </button>
          </div>
          {adding === "connector" && (
            <div className="row pj-adder">
              <select aria-label="Connection to add" defaultValue="" onChange={(e) => (e.target.value && bringConnector(e.target.value), setAdding(null))}>
                <option value="">Pick a connection…</option>
                {outsideConnectors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="pj-tiles">
            {inProject.map((id) => {
              const c = connectors.find((x) => x.id === id);
              const n = ws.repos.filter((r) => r.connector === id).length;
              return (
                <button key={id} className={cls("pj-tile", on({ kind: "connector", id }) && "on")} aria-pressed={on({ kind: "connector", id })} onClick={() => props.onPick({ kind: "connector", id })} data-testid={`service-${id}`}>
                  <span>{c?.name ?? id}</span>
                  <span className={cls("small", isHost(c?.type) && !n ? "pj-warn" : "dim")}>
                    {!c ? "missing" : isHost(c.type) ? (n ? `${n} repo${n === 1 ? "" : "s"} · only these` : "no repos yet: pick them") : c.type}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="pj-group">
          <div className="pj-group-head">
            <h3 className="cap">AI</h3>
            <span className="small dim">AI accounts its work may use</span>
            <span className="grow" />
            <button className="link" onClick={() => setAdding(adding === "provider" ? null : "provider")} disabled={!outsideAccounts.length}>
              + Account
            </button>
          </div>
          {adding === "provider" && (
            <div className="row pj-adder">
              <select aria-label="Account to add" defaultValue="" onChange={(e) => (e.target.value && bringAccount(e.target.value), setAdding(null))}>
                <option value="">Pick an account…</option>
                {outsideAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="pj-tiles">
            {!listed.length && (
              <div className="pj-tile">
                <span>Any account (Settings → AI)</span>
                <span className="small dim">Not limited: the app's jobs choose.</span>
              </div>
            )}
            {listed.map((id) => {
              const a = props.accounts.find((x) => x.id === id);
              return (
                <button key={id} className={cls("pj-tile", on({ kind: "provider", id }) && "on")} aria-pressed={on({ kind: "provider", id })} onClick={() => props.onPick({ kind: "provider", id })} data-testid={`account-${id}`}>
                  <span>{a?.name ?? id}</span>
                  <span className={cls("small", a ? "dim" : "pj-warn")}>{a ? a.type : "missing"}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="pj-group">
          <div className="pj-group-head">
            <h3 className="cap">Runs with</h3>
            <span className="small dim">what every agent run starts with</span>
          </div>
          <div className="pj-tiles">
            <button className={cls("pj-tile", on({ kind: "worktrees" }) && "on")} aria-pressed={on({ kind: "worktrees" })} onClick={() => props.onPick({ kind: "worktrees" })}>
              <span>Worktrees</span>
              <span className="small dim mono">
                {ws.worktrees.branchPrefix ?? "night-shift/"} · {ws.worktrees.where === "folder" ? ws.worktrees.folder : ws.worktrees.where === "beside" ? "beside each checkout" : "app's default folder"}
              </span>
              <span className="small dim">{ws.worktrees.setup ? `setup: ${ws.worktrees.setup}` : "no setup command"}</span>
              {ws.worktrees.required && <span className="small dim">every agent run gets one</span>}
            </button>
            <button className={cls("pj-tile", on({ kind: "variables" }) && "on")} aria-pressed={on({ kind: "variables" })} onClick={() => props.onPick({ kind: "variables" })}>
              <span>Variables</span>
              <span className="small dim mono">{envCount ? Object.keys(ws.env).join(" · ") : "none"}</span>
              <span className="small dim">secrets kept apart</span>
            </button>
            <button className={cls("pj-tile", on({ kind: "shell" }) && "on")} aria-pressed={on({ kind: "shell" })} onClick={() => props.onPick({ kind: "shell" })}>
              <span>Shell commands</span>
              <span className="small dim mono">{ws.shell.length ? ws.shell.join(" · ") : "none beyond the step's own"}</span>
            </button>
          </div>
        </div>
      </div>

      {outsideConnectors.length > 0 && (
        <div className="pj-group">
          <h3 className="cap">Outside this project</h3>
          <div className="pj-tiles">
            {outsideConnectors.map((c) => (
              <div key={c.id} className="pj-out">
                <span>{c.name}</span>
                <span className="grow" />
                <button className="link" onClick={() => bringConnector(c.id)}>
                  Bring in
                </button>
              </div>
            ))}
          </div>
          <span className="small dim">What the app has that this project's pipelines can't use. Other projects may.</span>
        </div>
      )}
    </>
  );
}
