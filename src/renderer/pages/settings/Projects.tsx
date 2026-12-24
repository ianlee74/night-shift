import { useEffect, useMemo, useState } from "react";
import { Err, Field, SuggestInput } from "../../components";
import { call, cls, fileToBase64, imageToIconPng, since, useAction, useCall, useNav, useProject } from "../../lib";
import { projectInitials } from "../../../shared/nav";
import { useModules, type CodeHostInfo } from "./shared";
import { ProjectExport } from "./ProjectExport";
import { ProjectImport } from "./wizard/ProjectImport";
import { seedWorkspace, type Access, type Workspace } from "../../../shared/workspace";

export { seedWorkspace };

/**
 * Projects → Settings. A project groups pipelines and can have its own budgets. With a workspace it
 * is also an environment: a boundary of repos, folders and connections its pipelines may use, and
 * what every agent run starts with. Cards pick the project; the boundary shows what it reaches; the
 * side panel edits what's picked and previews what a step starts with.
 */


/** Whether a connection type is a code host (GitHub, Azure DevOps), so its repos can be the project's. GitHub counts before the module list loads. */
function useCodeHosts() {
  const m = useModules();
  return (type?: string) => !!type && (type === "github" || !!m.data?.types.find((t) => t.kind === "connector" && t.name === type)?.codeHost);
}
const GITHUB_HOST: CodeHostInfo = { repoHint: "owner/name", repoPattern: "[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", issueNoun: "issue" };
const matches = (host: CodeHostInfo | undefined, repo: string) => new RegExp(`^(?:${(host ?? GITHUB_HOST).repoPattern})$`).test(repo);
const ACCESS: { id: Access; label: string }[] = [
  { id: "read", label: "Read" },
  { id: "branch", label: "Branch" },
  { id: "push", label: "Push" },
  { id: "pr", label: "Open PR" },
  { id: "merge", label: "Merge" },
];
const ACCESS_SAYS: Record<Access, string> = { read: "read only", branch: "branch", push: "branch, push", pr: "branch, push, open PR", merge: "up to merge" };

interface Backup {
  enabled: boolean;
  connector: string;
  repo: string;
  path: string;
  branch?: string;
  folder?: string;
  mode: "commit" | "pr";
  prBranch?: string;
  noCi: boolean;
  delaySec: number;
}
interface Project {
  id: string;
  name: string;
  description?: string;
  workspace?: Workspace;
  backup?: Backup;
}
interface Connector {
  id: string;
  name: string;
  type: string;
}
/** What `project.repo-choices` gives: each code connection's reachable repos. */
interface RepoChoices {
  connections: { connector: string; name: string; type?: string; host?: CodeHostInfo; repos: { repo: string; private: boolean; defaultBranch: string; path?: string }[]; error?: string }[];
  known: Record<string, { path?: string; defaultBranch?: string }>;
}
interface Worktree {
  workId: number;
  step: string;
  title: string;
  stage: string;
  since: number;
  repo: string;
  branch: string;
  dir: string;
}
interface Preview {
  repo: string | null;
  cwd: string;
  branch: string | null;
  setup: string | null;
  write: string[];
  read: string[];
  env: string[];
  shell: string[];
  may: string[];
}

type Pick = { kind: "repo"; key: string } | { kind: "folder"; i: number } | { kind: "connector"; id: string } | { kind: "provider"; id: string } | { kind: "variables" } | { kind: "shell" } | { kind: "worktrees" };

const CONFIG = ["config.changed", "app.ready"];

/** A short id from a name: lower-case letters, digits and dashes. */
export function slug(name: string, taken: string[]) {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "project";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

const short = (repo: string) => repo.slice(repo.indexOf("/") + 1);
/** Every connection in a workspace, once: the ones its repos come from, then the others. */
type Account = { id: string; name: string; type: string };
const services = (ws: Workspace) => [...new Set([...ws.repos.map((r) => r.connector), ...ws.connectors])];
type NewRepo = { connector: string; repo: string; path?: string; defaultBranch?: string };
/** A repo added to a workspace: "Open PR" access, with the checkout Night Shift knows. */
const withRepo = (ws: Workspace, r: NewRepo): Workspace["repos"] =>
  ws.repos.some((x) => repoKey(x) === repoKey(r)) ? ws.repos : [...ws.repos, { connector: r.connector, repo: r.repo, access: "pr", ...(r.path ? { path: r.path } : {}), ...(r.defaultBranch ? { defaultBranch: r.defaultBranch } : {}) }];
const repoKey = (r: { connector: string; repo: string }) => `${r.connector}\n${r.repo.toLowerCase()}`;
/** A colour for a project's mark, from its id. */
const hue = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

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

/** One card per project, and the New project form. */
export function ProjectCards(props: { projects: Project[]; pipelines: { project?: string }[]; paused: string[]; current?: string; startAdding?: boolean; onPick(id: string): void; onMade(id: string): void }) {
  const act = useAction();
  const { icons } = useProject();
  const [adding, setAdding] = useState(!!props.startAdding);
  const [name, setName] = useState("");
  const [importing, setImporting] = useState(false);
  const add = () =>
    void act
      .run(() => call<Project>("project.put", { config: { id: slug(name, props.projects.map((p) => p.id)), name: name.trim() } }))
      .then((made) => {
        if (!made) return;
        setName("");
        setAdding(false);
        props.onMade(made.id);
      });
  return (
    <div className="pj-cards" role="group" aria-label="Projects">
      {props.projects.map((p) => {
        const ws = p.workspace;
        const pls = props.pipelines.filter((x) => x.project === p.id).length;
        const paused = props.paused.includes(p.id);
        return (
          <button key={p.id} className={cls("pj-card", props.current === p.id && "on")} aria-pressed={props.current === p.id} onClick={() => props.onPick(p.id)} data-testid={`project-${p.id}`}>
            <span className="pj-card-head">
              {icons[p.id] ? <img className="pj-icon" src={icons[p.id]} alt="" /> : <span className="pj-dot" style={{ background: `hsl(${hue(p.id)} 70% 68%)` }} aria-hidden="true" />}
              <b>{p.name}</b>
              <span className="grow" />
              <span className={cls("small", paused ? "pj-warn" : "pj-ok")}>{paused ? "paused" : "running"}</span>
            </span>
            <span className="small dim">{ws ? `${ws.repos.length} repo${ws.repos.length === 1 ? "" : "s"} · ${ws.folders.length} folder${ws.folders.length === 1 ? "" : "s"} · ${services(ws).length} connection${services(ws).length === 1 ? "" : "s"}${ws.providers?.length ? ` · ${ws.providers.length} AI account${ws.providers.length === 1 ? "" : "s"}` : ""}` : "No boundary: reaches everything"}</span>
            <span className="small mono dim">
              {pls} pipeline{pls === 1 ? "" : "s"}
            </span>
          </button>
        );
      })}
      {adding ? (
        <form
          className="pj-card pj-new-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) add();
          }}
        >
          <Field label="New project">
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Website" data-testid="project-name" />
          </Field>
          <div className="row">
            <button className="primary" disabled={!name.trim() || act.busy} data-testid="project-add">
              Add project
            </button>
            <button type="button" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
          <Err error={act.error} />
        </form>
      ) : (
        <>
          <button className="pj-card pj-new" onClick={() => setAdding(true)} data-testid="project-new">
            + New project
          </button>
          <button className="pj-card pj-new" onClick={() => setImporting(true)} data-testid="project-import-open">
            + Import project…
          </button>
        </>
      )}
      {importing && <ProjectImport onClose={() => setImporting(false)} />}
    </div>
  );
}

function ProjectEditor(props: { p: Project; pipelines: { id: string; name: string; steps?: never[]; triggers?: never[] }[]; connectors: Connector[]; accounts: Account[]; onRemoved(): void }) {
  const { p } = props;
  const nav = useNav();
  const scope = useProject();
  const act = useAction();
  const [draft, setDraft] = useState<Project>(p);
  const [pick, setPick] = useState<Pick>(p.workspace?.repos[0] ? { kind: "repo", key: repoKey(p.workspace.repos[0]) } : { kind: "worktrees" });
  const [removing, setRemoving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(p);
  const ws = draft.workspace;
  const worktrees = useCall<Worktree[]>("project.worktrees", { id: p.id }, ["work.changed", "branch.changed", ...CONFIG]);
  const byId = (id: string) => props.connectors.find((c) => c.id === id);
  const isHost = useCodeHosts();
  const set = (w: Partial<Workspace>) => setDraft((d) => ({ ...d, workspace: { ...d.workspace!, ...w } }));

  const save = () => void act.run(() => call("project.put", { config: draft }), "Saved.");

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
          <label className="small">
            <input
              type="file"
              accept="image/*"
              hidden
              data-testid="project-icon-input"
              onChange={(e) => {
                chooseIcon(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <span className="button-like link">Choose icon…</span>
          </label>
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
          <button className="primary" disabled={!dirty || !draft.name.trim() || act.busy} onClick={save} data-testid="project-save">
            Save
          </button>
          <button className="danger" onClick={() => setRemoving(!removing)}>
            Remove…
          </button>
        </div>
      </div>
      <Err error={act.error} />
      {dirty && <p className="small dim">Save first to export: the file holds the saved project.</p>}
      {exporting && <ProjectExport project={p} pipelines={props.pipelines} onClose={() => setExporting(false)} />}
      {act.done && !dirty && <p className="small pj-ok">{act.done}</p>}
      {removing && (
        <div className="proj-confirm" role="alert">
          {props.pipelines.length ? (
            <span data-testid="project-remove-blocked">
              Every pipeline belongs to a project, so {p.name} stays while it has pipelines. Move them to another project (their Project field on the canvas) or delete them first: {props.pipelines.map((x) => x.name).join(", ")}.
            </span>
          ) : (
            <>
              <span>Remove {p.name}? Its budgets and secrets are removed.</span>
              <button className="danger" disabled={act.busy} onClick={() => void act.run(() => call("project.remove", { id: p.id })).then(() => (scope.id === p.id && scope.set(null), props.onRemoved()))} data-testid={`project-remove-${p.id}`}>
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
            <Boundary ws={ws} connectors={props.connectors} accounts={props.accounts} isHost={isHost} worktrees={worktrees.data ?? []} pick={pick} onPick={setPick} set={set} />
            <button className="link small" onClick={() => setDraft({ ...draft, workspace: undefined })}>
              Take the boundary away
            </button>
          </div>
          <aside className="pj-side" aria-label="Selected">
            <Panel pick={pick} p={draft} ws={ws} set={set} byId={byId} accounts={props.accounts} isHost={isHost} worktrees={worktrees.data ?? []} onPick={setPick} />
            <StepPreview p={p} repo={pick.kind === "repo" ? ws.repos.find((r) => repoKey(r) === pick.key)?.repo : undefined} dirty={dirty} />
          </aside>
        </div>
      )}
    </section>
  );
}

/** The last backup of a project (`project.backup-status`). */
interface BackupStatus {
  at: number;
  ok: boolean;
  commit?: string;
  branch?: string;
  prUrl?: string;
  noChanges?: boolean;
  error?: string;
  never?: boolean;
  pending: boolean;
}

/** Keeping a copy of the project in a repo: where, how, and how the last backup went. */
function BackupBlock(props: { p: Project; draft: Project; dirty: boolean; connectors: Connector[]; isHost(type?: string): boolean; set(b: Backup | undefined): void }) {
  const b = props.draft.backup;
  const act = useAction();
  const hosts = props.connectors.filter((c) => props.isHost(c.type));
  const choices = useCall<RepoChoices>("project.repo-choices", {}, CONFIG);
  const status = useCall<BackupStatus>(props.p.backup ? "project.backup-status" : null, { id: props.p.id }, ["backup.changed", ...CONFIG]);
  const put = (x: Partial<Backup>) => props.set({ ...b!, ...x });
  const conn = choices.data?.connections.find((c) => c.connector === b?.connector);
  const first = props.draft.workspace?.repos[0];
  const s = status.data;
  const link = (url: string, text: string) => (
    <a href={url} target="_blank" rel="noreferrer">
      {text}
    </a>
  );
  const line = !props.p.backup
    ? null
    : s?.pending
      ? "Waiting to back up…"
      : !s || s.never
        ? "Not backed up yet."
        : !s.ok
          ? `Backup failed: ${s.error}`
          : s.noChanges
            ? `No changes since ${since(s.at)} ago`
            : null;
  if (!b)
    return (
      <div className="pj-open" data-testid="project-backup-off">
        <p>
          <b>Not backed up.</b> Night Shift can keep a copy of this project's settings and pipelines in a Git repo you already have, and commit it when they change.
        </p>
        <button
          className="primary"
          onClick={() => props.set({ enabled: true, connector: first?.connector ?? hosts[0]?.id ?? "", repo: first?.repo ?? "", path: first?.path ?? "", mode: "commit", noCi: true, delaySec: 60 })}
          data-testid="project-backup-on"
        >
          Back up to a repo
        </button>
      </div>
    );
  return (
    <div className="pj-backup col" style={{ gap: 8 }} data-testid="project-backup">
      <b>Backup</b>
      <span className="small dim">
        Writes this project's settings (including variables and connection settings, but never secret values) and each pipeline as YAML into a folder of the repo. Use a private repo.
      </span>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <Field label="Connection">
          <select value={b.connector} onChange={(e) => put({ connector: e.target.value })} data-testid="project-backup-connector">
            {!hosts.some((c) => c.id === b.connector) && <option value={b.connector}>{b.connector || "Pick one"}</option>}
            {hosts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Repo">
          <SuggestInput
            className="mono"
            value={b.repo}
            placeholder={conn?.host?.repoHint ?? "owner/name"}
            onChange={(e) => put({ repo: e.target.value })}
            offers={(conn?.repos ?? []).map((r) => ({ value: r.repo, hint: r.path ?? "" }))}
            onPick={(v) => put({ repo: v, path: conn?.repos.find((r) => r.repo === v)?.path ?? choices.data?.known[v.toLowerCase()]?.path ?? b.path })}
            data-testid="project-backup-repo"
          />
        </Field>
        <Field label="Local checkout">
          <input className="mono" value={b.path} placeholder="e.g. C:\Code\my-repo" onChange={(e) => put({ path: e.target.value })} data-testid="project-backup-path" />
        </Field>
      </div>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <Field label="Branch">
          <input className="mono" value={b.branch ?? ""} placeholder="the repo's default branch" onChange={(e) => put({ branch: e.target.value || undefined })} data-testid="project-backup-branch" />
        </Field>
        <Field label="Folder in the repo">
          <input className="mono" value={b.folder ?? ""} placeholder={`night-shift/${props.p.id}`} onChange={(e) => put({ folder: e.target.value || undefined })} data-testid="project-backup-folder" />
        </Field>
        <Field label="How">
          <select value={b.mode} onChange={(e) => put({ mode: e.target.value as Backup["mode"] })} data-testid="project-backup-mode">
            <option value="commit">Commit to the branch</option>
            <option value="pr">Open a pull request</option>
          </select>
        </Field>
        {b.mode === "pr" && (
          <Field label="PR branch">
            <input className="mono" value={b.prBranch ?? ""} placeholder={`night-shift/backup-${props.p.id}`} onChange={(e) => put({ prBranch: e.target.value || undefined })} data-testid="project-backup-prbranch" />
          </Field>
        )}
        <Field label="Wait after a change (seconds)">
          <input type="number" min={0} max={3600} value={b.delaySec} onChange={(e) => put({ delaySec: Math.max(0, Math.min(3600, Math.round(Number(e.target.value) || 0))) })} data-testid="project-backup-delay" />
        </Field>
      </div>
      <label className="row" style={{ gap: 6 }}>
        <input type="checkbox" checked={b.noCi} onChange={(e) => put({ noCi: e.target.checked })} data-testid="project-backup-noci" />
        Add [no ci] to commit messages
      </label>
      <label className="row" style={{ gap: 6 }}>
        <input type="checkbox" checked={b.enabled} onChange={(e) => put({ enabled: e.target.checked })} data-testid="project-backup-enabled" />
        Back up automatically
      </label>
      <Err error={act.error} />
      <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <button disabled={!props.p.backup || props.dirty || act.busy} onClick={() => void act.run(() => call("project.backup", { id: props.p.id }))} data-testid="project-backup-now">
          Back up now
        </button>
        <button className="link small" onClick={() => props.set(undefined)} data-testid="project-backup-stop">
          Stop backing up
        </button>
        <span className="small dim" data-testid="project-backup-status">
          {line ??
            (s?.ok && !s.noChanges ? (
              <>
                Backed up {since(s.at)} ago · {s.prUrl ? <>PR {link(s.prUrl, s.prUrl)}</> : <span className="mono">{s.commit}</span>}
              </>
            ) : null)}
        </span>
      </div>
      <span className="small dim">Stopping leaves the files already in the repo. Save to apply changes.</span>
    </div>
  );
}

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

/** A repo entry without empty settings. */
function clean<T extends { path?: string; defaultBranch?: string; setup?: string }>(r: T): T {
  const out = { ...r };
  if (!out.path?.trim()) delete out.path;
  if (!out.defaultBranch?.trim()) delete out.defaultBranch;
  if (!out.setup?.trim()) delete out.setup;
  return out;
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

function Boundary(props: { ws: Workspace; connectors: Connector[]; accounts: Account[]; isHost(type?: string): boolean; worktrees: Worktree[]; pick: Pick; onPick(p: Pick): void; set(w: Partial<Workspace>): void }) {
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

function Panel(props: { pick: Pick; p: Project; ws: Workspace; accounts: Account[]; set(w: Partial<Workspace>): void; byId(id: string): Connector | undefined; isHost(type?: string): boolean; worktrees: Worktree[]; onPick(p: Pick): void }) {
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
          <div className="set-seg pj-seg" role="radiogroup" aria-label="How far steps may go">
            {ACCESS.map((a) => (
              <button key={a.id} role="radio" aria-checked={r.access === a.id} onClick={() => set({ repos: ws.repos.map((x, j) => (j === i ? { ...x, access: a.id } : x)) })}>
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
        <div className="set-seg" role="radiogroup" aria-label="Access">
          <button role="radio" aria-checked={!f.write} onClick={() => set({ folders: ws.folders.map((x, j) => (j === pick.i ? { ...x, write: false } : x)) })}>
            Read only
          </button>
          <button role="radio" aria-checked={f.write} onClick={() => set({ folders: ws.folders.map((x, j) => (j === pick.i ? { ...x, write: true } : x)) })}>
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

/** A code connection (GitHub, Azure DevOps) in a project: tick the repos its pipelines may use. */
function CodeHostRepos(props: { p: Project; c: Connector; ws: Workspace; set(w: Partial<Workspace>): void; onPick(p: Pick): void }) {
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

/** Where "the app's default" puts a project's worktrees: its folder in Settings → App's, else the data folder. */
function useDefaultWorktrees(projectId: string): string {
  const d = useCall<{ folder: string | null; dataFolder: string }>("worktrees.get", {}, CONFIG);
  if (!d.data) return "the app's default folder";
  const f = d.data.folder;
  if (!f) return "Night Shift's data folder";
  const sep = f.includes("\\") || !f.includes("/") ? "\\" : "/";
  return `${f.replace(/[\\/]+$/, "")}${sep}${projectId}`;
}

function Worktrees(props: { p: Project; ws: Workspace; set(w: Partial<Workspace>): void }) {
  const wt = props.ws.worktrees;
  const def = useDefaultWorktrees(props.p.id);
  const put = (w: Partial<Workspace["worktrees"]>) => props.set({ worktrees: { ...wt, ...w } });
  const tryIt = useAction();
  const [repo, setRepo] = useState(props.ws.repos[0]?.repo ?? "");
  return (
    <div className="pj-panel">
      <div>
        <span className="mono small dim">every repo in {props.p.name}</span>
        <h2 className="pj-panel-title">Worktrees</h2>
        <span className="small dim">Each item's AI Work step gets its own copy of the repo to work in.</span>
      </div>
      <label className="toggle">
        <input type="checkbox" checked={!!wt.required} onChange={(e) => put({ required: e.target.checked || undefined })} data-testid="worktree-required" />
        <span>Every agent run works in a worktree</span>
      </label>
      <span className="small dim">
        {wt.required
          ? props.ws.repos.length
            ? `An AI Work agent step without a git workspace of its own still gets one: of the item's repo (its repo field), else ${props.ws.repos[0]!.repo}. An item's steps share it, on one branch.`
            : "Add a repo under Code first: agent steps fail without one."
          : "Off: only AI Work steps with a git workspace get a worktree; other agent runs get an empty folder."}
      </span>
      <fieldset className="pj-radios">
        <legend className="small dim">Where they're made</legend>
        {(
          [
            ["data", `In the app's default folder (${def})`],
            ["beside", "Beside each checkout (<checkout>.worktrees)"],
            ["folder", "In this folder"],
          ] as const
        ).map(([v, label]) => (
          <label key={v} className="toggle">
            <input type="radio" name={`wt-${props.p.id}`} checked={wt.where === v} onChange={() => put({ where: v })} />
            <span>{label}</span>
          </label>
        ))}
        {wt.where === "folder" && <input className="mono" aria-label="Worktree folder" placeholder="e.g. D:\worktrees\my-game" value={wt.folder ?? ""} onChange={(e) => put({ folder: e.target.value || undefined })} />}
      </fieldset>
      <div className="pj-grid2">
        <Field label="Branches start with" help="A step's own prefix wins.">
          <input className="mono" value={wt.branchPrefix ?? ""} placeholder="night-shift/" onChange={(e) => put({ branchPrefix: e.target.value || undefined })} />
        </Field>
        <Field label="At most open at once" help="More wait their turn. An item that changes several repos counts once.">
          <input className="mono" inputMode="numeric" value={wt.max ?? ""} placeholder="no limit" onChange={(e) => put({ max: Number(e.target.value) > 0 ? Math.floor(Number(e.target.value)) : undefined })} />
        </Field>
      </div>
      <Field label="Keep a failed item's worktree" help="One with uncommitted changes is always kept.">
        <select value={wt.keepFailedDays ?? ""} onChange={(e) => put({ keepFailedDays: e.target.value === "" ? undefined : Number(e.target.value) })}>
          <option value="">Until I remove it</option>
          <option value="0">Remove it at the next clean-up</option>
          <option value="1">1 day</option>
          <option value="7">7 days</option>
          <option value="30">30 days</option>
        </select>
      </Field>
      <Field label="Run after making one" help="Runs in the new worktree, with the project's variables, before the agent starts. If it fails, the step fails and says why.">
        <textarea className="mono" rows={2} value={wt.setup ?? ""} placeholder="e.g. npm ci" onChange={(e) => put({ setup: e.target.value || undefined })} />
      </Field>
      {props.ws.repos.length > 0 && (
        <div className="pj-try">
          <div className="row">
            <select aria-label="Repo to try" value={repo} onChange={(e) => setRepo(e.target.value)}>
              {props.ws.repos.map((r) => (
                <option key={repoKey(r)} value={r.repo}>
                  {r.repo}
                </option>
              ))}
            </select>
            <button disabled={tryIt.busy || !repo} onClick={() => void tryIt.run(() => call<{ ok: boolean; output: string; ms: number }>("project.try-worktree", { id: props.p.id, repo }), (r) => `${r.ok ? "It worked" : "The setup failed"} (${Math.round(r.ms / 1000)}s).${r.output ? `\n${r.output.slice(-800)}` : ""}`)}>
              {tryIt.busy ? "Trying…" : "Try it: make a test worktree"}
            </button>
          </div>
          <span className="small dim">Uses the saved settings: makes one where they go, runs the setup, then removes it. No AI is used.</span>
          <Err error={tryIt.error} />
          {tryIt.done && <pre className="pj-term">{tryIt.done}</pre>}
        </div>
      )}
    </div>
  );
}

function Variables(props: { p: Project; ws: Workspace; set(w: Partial<Workspace>): void }) {
  const env = props.ws.env;
  const secrets = useCall<string[]>("secret.list", { scope: "project", id: props.p.id }, CONFIG);
  const act = useAction();
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [secret, setSecret] = useState(false);
  const prefix = `project:${props.p.id}:`;
  const ok = /^[A-Za-z_][A-Za-z0-9_]*$/.test(key);
  const add = () => {
    if (secret) void act.run(() => call("secret.set", { scope: "project", id: props.p.id, name: key, value })).then(() => (setKey(""), setValue("")));
    else {
      props.set({ env: { ...env, [key]: value } });
      setKey("");
      setValue("");
    }
  };
  return (
    <div className="pj-panel">
      <div>
        <span className="mono small dim">for agent runs and the setup command</span>
        <h2 className="pj-panel-title">Variables</h2>
      </div>
      <ul className="set-rows">
        {Object.entries(env).map(([k, v]) => (
          <li key={k}>
            <span className="mono">{k}</span>
            <span className="mono dim grow">{v}</span>
            <button className="link" aria-label={`Remove ${k}`} onClick={() => props.set({ env: Object.fromEntries(Object.entries(env).filter(([x]) => x !== k)) })}>
              Remove
            </button>
          </li>
        ))}
        {(secrets.data ?? []).map((n) => {
          const name = n.slice(prefix.length);
          return (
            <li key={n}>
              <span className="mono">{name}</span>
              <span className="mono dim grow">•••• secret</span>
              <button className="link" aria-label={`Remove secret ${name}`} onClick={() => void act.run(() => call("secret.delete", { scope: "project", id: props.p.id, name }))}>
                Remove
              </button>
            </li>
          );
        })}
        {!Object.keys(env).length && !secrets.data?.length && <li className="dim small">None yet.</li>}
      </ul>
      <form
        className="pj-grid2"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) add();
        }}
      >
        <Field label="Name">
          <input className="mono" value={key} onChange={(e) => setKey(e.target.value)} placeholder="NODE_ENV" />
        </Field>
        <Field label="Value">
          <input className="mono" type={secret ? "password" : "text"} value={value} onChange={(e) => setValue(e.target.value)} autoComplete="off" />
        </Field>
        <label className="toggle">
          <input type="checkbox" checked={secret} onChange={(e) => setSecret(e.target.checked)} />
          <span>Secret: saved encrypted now, never shown again</span>
        </label>
        <button disabled={!ok || act.busy}>{secret ? "Save secret" : "Add"}</button>
      </form>
      {key && !ok && <span className="small bad">Letters, digits and _, not starting with a digit.</span>}
      <Err error={act.error ?? secrets.error} />
    </div>
  );
}

function Shell(props: { ws: Workspace; set(w: Partial<Workspace>): void }) {
  const [text, setText] = useState("");
  return (
    <div className="pj-panel">
      <div>
        <span className="mono small dim">Claude Code Bash rules</span>
        <h2 className="pj-panel-title">Shell commands</h2>
        <span className="small dim">Agents may run these as well as the step's defaults. A step with its own tools list gets only its own. They run as you, with your access to this PC.</span>
      </div>
      <ul className="set-rows">
        {props.ws.shell.map((s) => (
          <li key={s}>
            <span className="mono grow">{s}</span>
            <button className="link" aria-label={`Remove ${s}`} onClick={() => props.set({ shell: props.ws.shell.filter((x) => x !== s) })}>
              Remove
            </button>
          </li>
        ))}
        {!props.ws.shell.length && <li className="dim small">None.</li>}
      </ul>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          const v = text.trim().replace(/^Bash\((.*)\)$/, "$1");
          if (v && !props.ws.shell.includes(v)) props.set({ shell: [...props.ws.shell, v] });
          setText("");
        }}
      >
        <input className="mono grow" aria-label="Shell command" placeholder="npm test:*" value={text} onChange={(e) => setText(e.target.value)} />
        <button>Add</button>
      </form>
    </div>
  );
}

function StepPreview(props: { p: Project; repo?: string; dirty: boolean }) {
  const v = useCall<Preview>("project.preview", { id: props.p.id, ...(props.repo ? { repo: props.repo } : {}) }, CONFIG);
  const lines = useMemo(() => {
    const d = v.data;
    if (!d) return [] as [string, string][];
    const out: [string, string][] = [["cwd", d.cwd]];
    if (d.branch) out.push(["branch", d.branch]);
    out.push(["setup", d.setup ?? "none"]);
    d.write.forEach((x, i) => out.push([i ? "" : "write", x]));
    d.read.forEach((x, i) => out.push([i ? "" : "read", x]));
    out.push(["env", d.env.length ? d.env.join("  ") : "none"]);
    out.push(["shell", d.shell.length ? d.shell.join("  ") : "the step's defaults"]);
    if (d.repo) out.push(["may", `${d.may.join(", ")} · never push the base branch`]);
    return out;
  }, [v.data]);
  const [shown, setShown] = useState(true);
  useEffect(() => setShown(true), [props.repo]);
  if (!v.data) return <Err error={v.error} />;
  return (
    <div className="pj-preview">
      <div className="row">
        <h3 className="pj-sub">What a step {v.data?.repo ? `on ${short(v.data.repo)} ` : ""}starts with</h3>
        <span className="grow" />
        <button className="link small" onClick={() => setShown(!shown)} aria-expanded={shown}>
          {shown ? "Hide" : "Show"}
        </button>
      </div>
      {shown && (
        <>
          <dl className="pj-term pj-term-grid" data-testid="project-preview">
            {lines.map(([k, val], i) => (
              <div key={i}>
                <dt>{k}</dt>
                <dd>{val}</dd>
              </div>
            ))}
          </dl>
          <span className="small dim">
            {props.dirty ? "Shows the saved settings: save to see your changes here. " : ""}Agents can read files outside these folders; they change files only where it says write.
          </span>
        </>
      )}
    </div>
  );
}
