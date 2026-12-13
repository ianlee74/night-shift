import { useState } from "react";
import { Err, Loading, Modal } from "../../components";
import { copy, downloadBase64, useCall } from "../../lib";
import { ConnectorIcon } from "./ConnectorIcon";

/** Export a project: pick its pipelines, see what goes in the file and what stays out, then copy or save it. */

interface Exported {
  yaml: string;
  /** The zip, base64. */
  zip: string;
  fileName: string;
  icon: boolean;
  secrets: { scope: string; id: string; name: string }[];
  needs: { at: string; kind: string }[];
  connectors: { id: string; name: string; type: string }[];
  pipelines: { id: string; name: string }[];
}

const LEFT_OUT: Record<string, string> = { checkout: "local checkouts", folder: "folders", command: "program paths", args: "program arguments" };

export function ProjectExport({ project, pipelines, onClose }: { project: { id: string; name: string }; pipelines: { id: string; name: string }[]; onClose(): void }) {
  const [picked, setPicked] = useState<string[]>(pipelines.map((p) => p.id));
  const [copied, setCopied] = useState(false);
  const file = useCall<Exported>("project.export", { id: project.id, pipelines: picked }, ["config.changed"]);
  const out = file.data;
  const left = out ? [...new Set(out.needs.map((n) => LEFT_OUT[n.kind] ?? n.kind))] : [];
  const toggle = (id: string) => setPicked((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  return (
    <Modal title="Export project" onClose={onClose} wide>
      <div data-testid="project-export">
        <p className="dim small" style={{ marginTop: 0 }}>
          One zip file with {project.name}'s settings, {out?.icon ? "its icon, " : ""}the pipelines you pick and the connections they use. Someone else imports it with Settings → Projects → Import project.
        </p>
        <div className="row">
          <b>Pipelines to include</b>
          <span className="grow" />
          <button className="link" onClick={() => setPicked(pipelines.map((p) => p.id))}>
            All
          </button>
          <button className="link" onClick={() => setPicked([])}>
            None
          </button>
        </div>
        {pipelines.length === 0 && <p className="dim small">This project has no pipelines yet; the file holds only its settings.</p>}
        {pipelines.map((p) => (
          <label key={p.id} className="row" style={{ gap: 6 }}>
            <input type="checkbox" checked={picked.includes(p.id)} onChange={() => toggle(p.id)} /> {p.name}
          </label>
        ))}
        {file.error ? (
          <Err error={file.error} />
        ) : !out ? (
          <Loading />
        ) : (
          <>
            <p style={{ marginBottom: 2 }}>
              <b>Connections that will be included</b>
            </p>
            {out.connectors.length === 0 && <p className="dim small">None.</p>}
            <ul className="small" style={{ marginTop: 0 }}>
              {out.connectors.map((c) => (
                <li key={c.id}>
                  <ConnectorIcon type={c.type} size={14} /> {c.name} <span className="dim">({c.type})</span>
                </li>
              ))}
            </ul>
            <p className="small" data-testid="export-icon">
              Icon: {out.icon ? "included" : "none"}
            </p>
            <p className="small" data-testid="export-secrets">
              Secrets are never written; whoever imports it is asked for: {out.secrets.length ? out.secrets.map((s) => `${s.scope} ${s.id} ${s.name}`).join(", ") : "nothing"}.
            </p>
            <p className="small" data-testid="export-left-out">
              Left out (asked for on import): {left.length ? left.join(", ") : "nothing"}.
            </p>
            <p className="pl-note small" role="note">
              The file does hold your pipelines' prompts, the connections' settings, channel ids and project variables. Only values that look like keys or tokens are checked for, so don't keep a password in a setting or a variable: use a secret.
            </p>
            <div className="row" style={{ marginTop: 8 }}>
              <span className="grow" />
              <button title="Copies the project file's text only, without the icon; the icon is only in the saved zip." onClick={() => void copy(out.yaml).then((ok) => (setCopied(ok), setTimeout(() => setCopied(false), 1500)))}>
                {copied ? "Copied" : "Copy"}
              </button>
              <button className="primary" onClick={() => downloadBase64(out.fileName || `${project.id}.night-shift-project.zip`, out.zip, "application/zip")}>
                Save as a file
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
