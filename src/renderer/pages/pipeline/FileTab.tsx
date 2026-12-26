import { useState } from "react";
import { Err, Loading, ProgramsToApprove, type ProgramToApprove } from "../../components";
import { call, copy, download, useAction, useCall, useProject } from "../../lib";
import { ProjectImport } from "../settings/wizard/ProjectImport";
import { projectFor, type ProjectChoice } from "./parts";
import "./pipeline.css";

/** A pipeline as a file: the YAML that `pipeline.export` writes, and importing one (`pipeline.import`). */

interface Exported {
  yaml: string;
  secrets: { scope: string; id: string; name: string }[];
}
interface Imported {
  connectors: string[];
  /** Programs its new connections would start, which wait for your approval. */
  programs: ProgramToApprove[];
  presets: string[];
  pipelines: { id: string; name: string; problems: { level: "error" | "warning"; message: string; at?: string }[] }[];
  secrets: { scope: string; id: string; name: string }[];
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
      {dirty && <p className="pl-note" style={{ marginBottom: 8 }}>This is the applied pipeline. Your changes aren't in it until you Save.</p>}
      <pre className="pl-yaml">{yaml}</pre>
      <p className="pl-note" style={{ marginTop: 8 }}>
        The file holds the pipeline with the connectors and presets it uses. Secrets are never written to it
        {secrets.length ? `; whoever imports it sets these again: ${secrets.map((s) => `${s.id} ${s.name}`).join(", ")}.` : "."} An imported copy arrives stopped.
      </p>
    </div>
  );
}

/**
 * Paste or choose a pipeline file, check it, then import it into the project chosen for it. Everything
 * it makes arrives stopped.
 */
export function useImport(into: ProjectChoice | null) {
  const [yaml, setYaml] = useState("");
  const [checked, setChecked] = useState<Imported | null>(null);
  const [made, setMade] = useState<Imported | null>(null);
  const act = useAction();
  const scope = useProject();
  const where = !into ? "" : "id" in into ? (scope.projects.find((p) => p.id === into.id)?.name ?? into.id) : into.name;
  const edit = (v: string) => (setYaml(v), setChecked(null), setMade(null), act.setError(null));
  /** Checks the file without making anything. */
  const check = () => act.run(() => call<Imported>("pipeline.import", { yaml, dryRun: true })).then((r) => r && setChecked(r));
  /** Imports the file, stopped. */
  const make = () =>
    act.run(async () => {
      const r = await call<Imported>("pipeline.import", { yaml, dryRun: false, project: await projectFor(into!) });
      setMade(r);
      return r;
    });
  return { yaml, edit, checked, made, act, where, check, make };
}
export type ImportState = ReturnType<typeof useImport>;

const names = (r: Imported) => [...r.pipelines.map((x) => `pipeline ${x.name}`), ...r.connectors.map((x) => `connector ${x}`), ...r.presets.map((x) => `preset ${x}`)].join(", ");

/** The file chooser, the YAML box and what checking or importing it found. The buttons are the caller's. */
export function ImportFields({ s, onMade, intro = true }: { s: ImportState; onMade?(id: string): void; intro?: boolean }) {
  const { yaml, edit, checked, made, act, where } = s;
  const [wizard, setWizard] = useState(false);
  const isProjectFile = /^kind:\s*project\s*$/m.test(yaml);
  return (
    <div className="pl-file" data-testid="pipeline-import">
      {intro && (
        <p className="dim" style={{ marginTop: 0 }}>
          Paste a pipeline file here or choose one. It is checked first; the pipeline arrives stopped, so look it over on its canvas, then Start.
          <span data-testid="import-project"> It goes in {where}.</span>
        </p>
      )}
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
      <textarea rows={10} aria-label="Pipeline file (YAML)" placeholder="nightShift: 3&#10;pipelines: …" value={yaml} onChange={(e) => edit(e.target.value)} spellCheck={false} />
      {isProjectFile && (
        <div className="pl-note" data-testid="import-project-file">
          <p style={{ margin: "0 0 6px" }}>This is a project file. Import it with the project wizard, which asks which pipelines and connections to use.</p>
          <button className="primary" onClick={() => setWizard(true)}>
            Open Import project
          </button>
        </div>
      )}
      {wizard && <ProjectImport initialYaml={yaml} onClose={() => setWizard(false)} />}
      {!isProjectFile && <Err error={act.error} />}
      {checked && !made && checked.pipelines.some((x) => x.problems.length) && (
        <ul className="small" data-testid="import-problems">
          {checked.pipelines.flatMap((x) => x.problems.map((m, i) => <li key={x.id + i} className={m.level === "error" ? "bad" : "dim"}>{x.id}{m.at ? ` · ${m.at}` : ""}: {m.message}{m.level === "error" ? " (it can't start until this is fixed)" : ""}</li>))}
        </ul>
      )}
      {checked && !made && (
        <p className="ok-text small" data-testid="import-checked">
          It would make in {where}: {names(checked)}.
        </p>
      )}
      {(made ?? checked) && <ProgramsToApprove list={(made ?? checked)!.programs} />}
      {made && (
        <div data-testid="import-made">
          <p className="ok-text small">
            Imported, stopped, in {where}: {names(made)}.
          </p>
          {made.secrets.length > 0 && <p className="small">Set these secrets in Settings before you start it: {made.secrets.map((x) => `${x.id} ${x.name}`).join(", ")}.</p>}
          {onMade && made.pipelines[0] && (
            <button className="primary" onClick={() => onMade(made.pipelines[0]!.id)}>
              Open {made.pipelines[0].name}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Fields plus their own Check it / Import, stopped buttons: the canvas's File… modal. */
export function ImportBox({ into, onMade }: { into: ProjectChoice; onMade?(id: string): void }) {
  const s = useImport(into);
  return (
    <>
      <ImportFields s={s} onMade={onMade} />
      {!s.made && (
        <div className="row" style={{ marginTop: 8 }}>
          <span className="grow" />
          <button disabled={s.act.busy || !s.yaml.trim()} onClick={() => void s.check()}>
            Check it
          </button>
          <button className="primary" disabled={s.act.busy || !s.checked} title={s.checked ? undefined : "Check it first"} onClick={() => void s.make()}>
            Import, stopped
          </button>
        </div>
      )}
    </>
  );
}
