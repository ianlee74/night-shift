import { rove } from "../../roving";
import type { Workspace } from "../../../shared/workspace";
import type { Project, Connector, Worktree, Pick, Account } from "./project-model";
import { RepoPanel } from "./ProjectRepo";
import { CodeHostRepos } from "./ProjectRepos";
import { Worktrees } from "./ProjectWorktrees";
import { Variables } from "./ProjectVariables";
import { UsedByPipelines } from "./UsedByPipelines";
import { Shell } from "./ProjectShell";

/** A project's settings: the side panel for what is picked in the boundary. */

interface PanelProps {
  p: Project;
  ws: Workspace;
  accounts: Account[];
  set(w: Partial<Workspace>): void;
  byId(id: string): Connector | undefined;
  isHost(type?: string): boolean;
  worktrees: Worktree[];
  onPick(p: Pick): void;
}

export function Panel(props: PanelProps & { pick: Pick }) {
  const { pick, ws, set } = props;
  if (pick.kind === "repo") return <RepoPanel repo={pick.key} p={props.p} ws={ws} set={set} byId={props.byId} worktrees={props.worktrees} onPick={props.onPick} />;
  if (pick.kind === "folder") return <FolderPanel {...props} i={pick.i} />;
  if (pick.kind === "connector") return <ConnectionPanel {...props} id={pick.id} />;
  if (pick.kind === "provider") return <AccountPanel {...props} id={pick.id} />;
  if (pick.kind === "variables") return <Variables p={props.p} ws={ws} set={set} />;
  if (pick.kind === "shell") return <Shell ws={ws} set={set} />;
  return <Worktrees p={props.p} ws={ws} set={set} />;
}

function FolderPanel(props: PanelProps & { i: number }) {
  const { ws, set } = props;
  const f = ws.folders[props.i];
  if (!f) return <p className="dim small">Pick something in the boundary.</p>;
  return (
    <div className="pj-panel">
      <div>
        <span className="mono small dim">folder in {props.p.name}</span>
        <h2 className="mono pj-panel-title">{f.path}</h2>
      </div>
      <div className="set-seg" role="radiogroup" aria-label="Access" onKeyDown={(e) => rove(e, "radio", true)}>
        <button role="radio" aria-checked={!f.write} tabIndex={f.write ? -1 : 0} onClick={() => set({ folders: ws.folders.map((x, j) => (j === props.i ? { ...x, write: false } : x)) })}>
          Read only
        </button>
        <button role="radio" aria-checked={f.write} tabIndex={f.write ? 0 : -1} onClick={() => set({ folders: ws.folders.map((x, j) => (j === props.i ? { ...x, write: true } : x)) })}>
          Read and write
        </button>
      </div>
      <span className="small dim">Agent runs are given it. Read only: their file tools can't change it.</span>
      <div className="row">
        <button className="danger" onClick={() => (set({ folders: ws.folders.filter((_, j) => j !== props.i) }), props.onPick({ kind: "worktrees" }))}>
          Take out of project
        </button>
      </div>
    </div>
  );
}

function ConnectionPanel(props: PanelProps & { id: string }) {
  const { ws, set } = props;
  const c = props.byId(props.id);
  if (c && props.isHost(c.type)) return <CodeHostRepos key={c.id} p={props.p} c={c} ws={ws} set={set} onPick={props.onPick} />;
  const viaRepo = ws.repos.some((r) => r.connector === props.id);
  return (
    <div className="pj-panel">
      <div>
        <span className="mono small dim">connection in {props.p.name}</span>
        <h2 className="pj-panel-title">{c?.name ?? props.id}</h2>
        <span className="small dim">{c?.type ?? "This connection doesn't exist any more."}</span>
      </div>
      <p className="small dim">
        {viaRepo
          ? "In because of its repos. Its pipelines reach only the repos in this project, each as far as its access says."
          : "Its pipelines may use it: triggers, steps and AI tools. A pipeline that uses a connection outside its project can't start, and says why."}
      </p>
      <UsedByPipelines connector={props.id} project={props.p.id} />
      {!viaRepo && (
        <div className="row">
          <button className="danger" onClick={() => (set({ connectors: ws.connectors.filter((x) => x !== props.id) }), props.onPick({ kind: "worktrees" }))}>
            Take out of project
          </button>
        </div>
      )}
    </div>
  );
}

function AccountPanel(props: PanelProps & { id: string }) {
  const { ws, set } = props;
  const a = props.accounts.find((x) => x.id === props.id);
  return (
    <div className="pj-panel">
      <div>
        <span className="mono small dim">account in {props.p.name}</span>
        <h2 className="pj-panel-title">{a?.name ?? props.id}</h2>
        <span className="small dim">{a?.type ?? "This account doesn't exist any more."}</span>
      </div>
      <p className="small dim">
        Its work may use only the accounts listed here. A job whose chain (Settings → AI) names none of them uses these, each with its default model. When they're all paused or over budget, work waits; it never moves to an account outside the project.
      </p>
      <div className="row">
        <button className="danger" onClick={() => (set({ providers: (ws.providers ?? []).filter((x) => x !== props.id) }), props.onPick({ kind: "worktrees" }))}>
          Take out of project
        </button>
      </div>
    </div>
  );
}
