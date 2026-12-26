import { Err, Field, SuggestInput } from "../../components";
import { call, since, useAction, useCall } from "../../lib";
import { type Backup, type Project, type Connector, type RepoChoices, CONFIG } from "./project-model";

/** A project's settings: its backup to a repo. */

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
export function BackupBlock(props: { p: Project; draft: Project; dirty: boolean; connectors: Connector[]; isHost(type?: string): boolean; set(b: Backup | undefined): void }) {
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
