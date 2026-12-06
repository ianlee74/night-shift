import { useState } from "react";
import { Err, Loading } from "../../components";
import { call, copy, download, useAction, useCall, useProject } from "../../lib";
import { putInProject } from "./parts";
import "./pipeline.css";

/** A pipeline as a file: the YAML that `pipeline.export` writes, and importing one (`pipeline.import`). */

interface Exported {
  yaml: string;
  secrets: { scope: string; id: string; name: string }[];
}
interface Imported {
  connectors: { id: string; name: string }[];
  workers: { id: string; name: string; role: string }[];
  pipelines: { id: string; name: string }[];
  secrets: { scope: string; id: string; name: string }[];
  droppedPromptFiles: { worker: string; key: string; path: string }[];
  dryRun: boolean;
}

export function ExportView({ id, dirty }: { id: string; dirty: boolean }) {
  const file = useCall<Exported>("pipeline.export", { id }, ["config.changed"]);
  const [copied, setCopied] = useState(false);
  if (file.error) return <Err error={file.error} />;
  if (!file.data) return <Loading />;
  const { yaml, secrets } = file.data;
  return (
    <div className="pl-file" data-testid="pipeline-file">
      <div className="row" style={{ marginBottom: 10 }}>
        <span className="mono dim">{id}.night-shift.yml</span>
        <span className="grow" />
        <button onClick={() => void copy(yaml).then((ok) => (setCopied(ok), setTimeout(() => setCopied(false), 1500)))}>{copied ? "Copied" : "Copy"}</button>
        <button onClick={() => download(`${id}.night-shift.yml`, yaml, "text/yaml")}>Save as a file</button>
      </div>
      {dirty && <p className="pl-note" style={{ marginBottom: 8 }}>This is the applied pipeline. Your draft isn't in it until you press Apply.</p>}
      <pre className="pl-yaml">{yaml}</pre>
      <p className="pl-note" style={{ marginTop: 8 }}>
        The file holds the pipeline with its workers and connectors. Secrets are never written to it
        {secrets.length ? `; whoever imports it sets these again: ${secrets.map((s) => `${s.id} ${s.name}`).join(", ")}.` : "."} An imported copy arrives stopped.
      </p>
    </div>
  );
}

/**
 * Paste or choose a pipeline file, check it, then import it. Everything it makes arrives stopped,
 * and in the project chosen in the switcher when there is one.
 */
export function ImportBox({ onMade }: { onMade?(id: string): void }) {
  const [yaml, setYaml] = useState("");
  const [checked, setChecked] = useState<Imported | null>(null);
  const [made, setMade] = useState<Imported | null>(null);
  const act = useAction();
  const project = useProject();
  // Where the import ended up: the chosen project's name, or why it couldn't be put there.
  const [placed, setPlaced] = useState<{ name: string; error?: string } | null>(null);
  const edit = (v: string) => (setYaml(v), setChecked(null), setMade(null), setPlaced(null), act.setError(null));
  // The import command takes no project, so what it made is put in the chosen one right after.
  const run = async () => {
    const r = await call<Imported>("pipeline.import", { yaml, dryRun: false });
    if (project.id && project.name) {
      try {
        await putInProject(project.id, { pipelines: r.pipelines.map((x) => x.id), workers: r.workers.map((x) => x.id) });
        setPlaced({ name: project.name });
      } catch (err) {
        setPlaced({ name: project.name, error: (err as Error).message });
      }
    }
    // Shown only now, so "Open" can't be pressed before the project is saved.
    setMade(r);
    return r;
  };
  const names = (r: Imported) => [...r.pipelines.map((x) => `pipeline ${x.name}`), ...r.workers.map((x) => `${x.role} ${x.name}`), ...r.connectors.map((x) => `connector ${x.name}`)].join(", ");
  return (
    <div className="pl-file" data-testid="pipeline-import">
      <p className="dim" style={{ marginTop: 0 }}>
        Paste a pipeline file here or choose one. It is checked first; the pipeline and its workers arrive stopped, so review them, then Start.
        {project.name && <span data-testid="import-project"> It will be added to {project.name}.</span>}
      </p>
      <div className="row" style={{ marginBottom: 8 }}>
        <label className="pl-note" htmlFor="pl-import-file">
          File
        </label>
        <input
          id="pl-import-file"
          type="file"
          accept=".yml,.yaml,text/yaml"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void f.text().then(edit);
          }}
        />
      </div>
      <textarea rows={10} aria-label="Pipeline file (YAML)" placeholder="nightShift: 1&#10;pipelines: …" value={yaml} onChange={(e) => edit(e.target.value)} spellCheck={false} />
      <Err error={act.error} />
      {checked && !made && (
        <p className="ok-text small" data-testid="import-checked">
          It passes its check. It would make{project.name ? ` in ${project.name}` : ""}: {names(checked)}.
        </p>
      )}
      {made && (
        <div data-testid="import-made">
          <p className="ok-text small">
            Imported, stopped{placed && !placed.error ? `, in ${placed.name}` : ""}: {names(made)}.
          </p>
          {placed?.error && (
            <p className="bad small">
              It couldn't all be added to {placed.name} ({placed.error}). Set the project on the pipeline's page and on its workers in Settings.
            </p>
          )}
          {made.secrets.length > 0 && <p className="small">Set these secrets in Settings before you start it: {made.secrets.map((s) => `${s.id} ${s.name}`).join(", ")}.</p>}
          {made.droppedPromptFiles.length > 0 && <p className="small dim">Prompt files weren't carried over (they are paths on another machine): {made.droppedPromptFiles.map((d) => `${d.worker} ${d.key}`).join(", ")}.</p>}
          {onMade && made.pipelines[0] && (
            <button className="primary" onClick={() => onMade(made.pipelines[0]!.id)}>
              Open {made.pipelines[0].name}
            </button>
          )}
        </div>
      )}
      {!made && (
        <div className="row" style={{ marginTop: 8 }}>
          <span className="grow" />
          <button disabled={act.busy || !yaml.trim()} onClick={() => void act.run(() => call<Imported>("pipeline.import", { yaml, dryRun: true })).then((r) => r && setChecked(r))}>
            Check it
          </button>
          <button className="primary" disabled={act.busy || !checked} title={checked ? undefined : "Check it first"} onClick={() => void act.run(run)}>
            Import, stopped
          </button>
        </div>
      )}
    </div>
  );
}
