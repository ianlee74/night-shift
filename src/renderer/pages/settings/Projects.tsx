import { useRef, useState } from "react";
import { ConfirmDialog, ConflictNote, Err, StatusText } from "../../components";
import { useDraft } from "../../draft";
import { clearUnsaved, leaving } from "../../unsaved";
import { widened } from "./widening";
import { call, fileToBase64, imageToIconPng, useAction, useCall, useNav, useProject } from "../../lib";
import { projectInitials } from "../../../shared/nav";
import { ProjectExport } from "./ProjectExport";
import { seedWorkspace, type Workspace } from "../../../shared/workspace";
import { useCodeHosts, type Project, type Connector, type Worktree, type Pick, CONFIG, type Account, repoKey } from "./project-model";
import { BackupBlock } from "./ProjectBackup";
import { Boundary } from "./ProjectBoundary";
import { Panel } from "./ProjectPanel";
import { StepPreview } from "./ProjectPreview";
import { variableKey } from "./ProjectVariables";

export { seedWorkspace };

/**
 * Projects → Settings. A project groups pipelines and can have its own budgets. With a workspace it
 * is also an environment: a boundary of repos, folders and connections its pipelines may use, and
 * what every agent run starts with. Cards pick the project; the boundary shows what it reaches; the
 * side panel edits what's picked and previews what a step starts with.
 */

/** A project's settings, on the Projects page: its name, pipelines, boundary, backup and what a step starts with. */
export function ProjectSettings(props: { p: Project; onRemoved(): void }) {
  const pipelines = useCall<{ id: string; name: string; project?: string; steps?: never[]; triggers?: never[] }[]>("pipeline.list", {}, CONFIG);
  const connectors = useCall<Connector[]>("connector.list", {}, CONFIG);
  const accounts = useCall<Account[]>("provider.list", {}, CONFIG);
  return (
    <ProjectEditor key={props.p.id} p={props.p} pipelines={(pipelines.data ?? []).filter((x) => x.project === props.p.id)} connectors={connectors.data ?? []} accounts={accounts.data ?? []} onRemoved={props.onRemoved} />
  );
}

export type { Project };

function ProjectEditor(props: { p: Project; pipelines: { id: string; name: string; steps?: never[]; triggers?: never[] }[]; connectors: Connector[]; accounts: Account[]; onRemoved(): void }) {
  const { p } = props;
  const nav = useNav();
  const scope = useProject();
  const act = useAction();
  const edit = useDraft<Project>(p, { key: `project:${p.id}`, label: `the settings of the project ${p.name}` });
  const { value: draft, set: setDraft, dirty } = edit;
  const [pick, setPick] = useState<Pick>(p.workspace?.repos[0] ? { kind: "repo", key: repoKey(p.workspace.repos[0]) } : { kind: "worktrees" });
  /** Shows another pick's panel. A variable typed but not added goes with its panel, so it asks about that first. */
  const show = (to: Pick) => (to.kind === "variables" ? setPick(to) : leaving(() => setPick(to), variableKey(p.id)));
  const [removing, setRemoving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const iconInput = useRef<HTMLInputElement>(null);
  /** What saving would newly allow, while the owner is asked about it. */
  const [wider, setWider] = useState<string[] | null>(null);
  const ws = draft.workspace;
  const worktrees = useCall<Worktree[]>("project.worktrees", { id: p.id }, ["work.changed", "branch.changed", ...CONFIG]);
  const byId = (id: string) => props.connectors.find((c) => c.id === id);
  const isHost = useCodeHosts();
  const set = (w: Partial<Workspace>) => setDraft((d) => ({ ...d, workspace: { ...d.workspace!, ...w } }));

  const save = async () => {
    const sent = draft;
    const r = await act.attempt(() => call<Project>("project.put", { config: sent }), "Saved.");
    if (!r.ok) return;
    setWider(null);
    edit.accept(sent, r.value);
  };
  const gains = dirty ? widened(edit.base.workspace, ws, { connector: (id) => byId(id)?.name ?? id, provider: (id) => props.accounts.find((a) => a.id === id)?.name ?? id }) : [];
  const remove = async () => {
    const r = await act.attempt(() => call("project.remove", { id: p.id }));
    if (!r.ok) return;
    clearUnsaved();
    if (scope.id === p.id) scope.set(null);
    props.onRemoved();
  };

  const icon = scope.icons[p.id];
  const chooseIcon = (file: File | undefined) => {
    if (!file) return;
    void act.run(async () => {
      // An SVG goes as it is, so it stays sharp. Anything else is scaled to a PNG; if the browser can't
      // decode it, the file goes as it is too. The host checks what it gets by content.
      const svg = file.type === "image/svg+xml" || /\.svg$/i.test(file.name);
      const data = svg ? await fileToBase64(file) : await imageToIconPng(file).catch(() => fileToBase64(file));
      await call("project.icon-set", { id: p.id, data });
    });
  };

  return (
    <section className="card pj-editor" aria-label={p.name}>
      <div className="pj-head">
        <div className="pj-icon-box">
          <div className="pj-icon-tile" data-testid="project-icon-tile" aria-hidden="true">
            {icon ? <img src={icon} alt="" /> : projectInitials(p.name)}
          </div>
          <>
            <input
              ref={iconInput}
              type="file"
              accept="image/*"
              hidden
              data-testid="project-icon-input"
              onChange={(e) => {
                chooseIcon(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <button className="link small" disabled={act.busy} onClick={() => iconInput.current?.click()}>
              Choose icon…
            </button>
          </>
          {icon && (
            <button className="link small" disabled={act.busy} onClick={() => void act.run(() => call("project.icon-clear", { id: p.id }))} data-testid="project-icon-remove">
              Remove icon
            </button>
          )}
        </div>
        <div className="pj-title">
          <input aria-label="Project name" className="pj-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <input aria-label="What it is" className="pj-desc" value={draft.description ?? ""} placeholder="What it is (optional)" onChange={(e) => setDraft({ ...draft, description: e.target.value || undefined })} />
          <span className="small dim">
            <span className="mono">{p.id}</span> · {props.pipelines.length ? props.pipelines.map((x, i) => (
              <span key={x.id}>
                {i ? ", " : ""}
                <button className="link" onClick={() => nav.go("pipelines", { id: x.id })}>
                  {x.name}
                </button>
              </span>
            )) : "no pipelines yet"}
          </span>
        </div>
        <div className="row">
          <button onClick={() => scope.set(scope.id === p.id ? null : p.id)} aria-pressed={scope.id === p.id} data-testid={`project-show-${p.id}`}>
            {scope.id === p.id ? "Showing · show all" : "Show only this"}
          </button>
          <button disabled={dirty} title={dirty ? "Save first: the file holds the saved project" : undefined} onClick={() => setExporting(true)} data-testid="project-export-open">
            Export…
          </button>
          <button className="primary" disabled={!dirty || edit.conflict || !draft.name.trim() || act.busy} onClick={() => (gains.length ? setWider(gains) : void save())} data-testid="project-save">
            {gains.length ? "Save…" : "Save"}
          </button>
          <button className="danger" onClick={() => setRemoving(!removing)}>
            Remove…
          </button>
        </div>
      </div>
      <Err error={act.error} />
      <ConflictNote what={p.name} draft={edit} />
      {wider && (
        <ConfirmDialog title={`Let ${p.name}'s pipelines do more?`} confirm="Save and allow" busy={act.busy} error={act.error} onConfirm={() => void save()} onClose={() => setWider(null)} testId="project-wider">
          <p>With this saved, its pipelines and their agents can:</p>
          <ul>
            {wider.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </ConfirmDialog>
      )}
      {dirty && <p className="small dim">Save first to export: the file holds the saved project.</p>}
      {exporting && <ProjectExport project={p} pipelines={props.pipelines} onClose={() => setExporting(false)} />}
      <StatusText text={dirty ? null : act.done} className="small pj-ok" />
      {removing && (
        <div className="proj-confirm" role="alert">
          {props.pipelines.length ? (
            <span data-testid="project-remove-blocked">
              Every pipeline belongs to a project, so {p.name} stays while it has pipelines. Move them to another project (their Project field on the canvas) or delete them first: {props.pipelines.map((x) => x.name).join(", ")}.
            </span>
          ) : (
            <>
              <span>Remove {p.name}? Its budgets and secrets are removed.</span>
              <button className="danger" disabled={act.busy} onClick={() => void remove()} data-testid={`project-remove-${p.id}`}>
                Remove project
              </button>
            </>
          )}
          <button onClick={() => setRemoving(false)}>{props.pipelines.length ? "OK" : "Keep it"}</button>
        </div>
      )}

      <BackupBlock p={p} draft={draft} dirty={dirty} connectors={props.connectors} isHost={isHost} set={(backup) => setDraft((d) => ({ ...d, backup }))} />

      {!ws ? (
        <div className="pj-open">
          <p>
            <b>{p.name} has no boundary.</b> Its pipelines can use every connection, repo and folder, as before. Give it one to say which repos, folders and connections they may use, how far
            they may go in each repo, and what every agent run starts with.
          </p>
          <button className="primary" onClick={() => setDraft({ ...draft, workspace: seedWorkspace(props.pipelines) })} data-testid="project-boundary">
            Set a boundary
          </button>
          <span className="small dim">It starts with the repos and connections its pipelines use now, so nothing stops working. Save to apply it.</span>
        </div>
      ) : (
        <div className="pj-body">
          <div className="pj-main">
            <Boundary ws={ws} connectors={props.connectors} accounts={props.accounts} isHost={isHost} worktrees={worktrees.data ?? []} pick={pick} onPick={show} set={set} />
            <button className="link small" onClick={() => leaving(() => setDraft((d) => ({ ...d, workspace: undefined })), variableKey(p.id))}>
              Take the boundary away
            </button>
          </div>
          <aside className="pj-side" aria-label="Selected">
            <Panel pick={pick} p={draft} ws={ws} set={set} byId={byId} accounts={props.accounts} isHost={isHost} worktrees={worktrees.data ?? []} onPick={show} />
            <StepPreview p={p} repo={pick.kind === "repo" ? ws.repos.find((r) => repoKey(r) === pick.key)?.repo : undefined} dirty={dirty} />
          </aside>
        </div>
      )}
    </section>
  );
}
