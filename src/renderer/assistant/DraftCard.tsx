import { useCall } from "../lib";
import { ProgramsToApprove } from "../components";
import { ProjectChoiceField, useProjectChoice, type ProjectChoice } from "../pages/pipeline/parts";
import { errorMarks, PipelineDiagram } from "./PipelineDiagram";
import type { Entry } from "./entries";

/** The designer's draft: what it would make, whether it passes its check, and Import. */
export function DraftCard({ e, busy, projectName, onDraft }: { e: Extract<Entry, { kind: "draft" }>; busy: boolean; projectName: string | null; onDraft(what: "check" | "import", d: Extract<Entry, { kind: "draft" }>, into?: ProjectChoice): void }) {
  const d = e.draft;
  // Every pipeline belongs to a project: the one being looked at, or one picked here.
  const into = useProjectChoice();
  const s = d.summary;
  // Imported counts only while what it made is still here: once deleted, the draft can be imported again.
  const list = useCall<{ id: string }[]>(e.imported ? "pipeline.list" : null, {}, ["config.changed"]);
  const imported = e.imported && !(list.data && !e.imported.pipelines.some((id) => list.data!.some((p) => p.id === id))) ? e.imported : null;
  return (
    <div className="as-entry as-draft" data-testid="assistant-draft">
      <div className="as-meta">draft · checked with a dry run · nothing imported yet</div>
      <div className="as-card">
        <div className="small as-wrap">
          <b>Draft</b> <span className="mono">{d.path}</span> {d.ok ? <span className="badge ok">passes its check</span> : <span className="badge bad">doesn't pass yet</span>}
        </div>
        {s?.pipelines.map((p) =>
          p.graph ? (
            <PipelineDiagram key={p.id} pipeline={p.graph} title={`${p.name} (${p.id})`} marks={errorMarks([...p.graph.triggers, ...p.graph.steps].map((x) => String(x.id)), p.errors)} testid="assistant-draft-diagram" />
          ) : null,
        )}
        {!d.ok && d.error && <div className="small bad as-wrap">{d.error}</div>}
        {d.ok && s && (
          <div className="small as-draft-summary" data-testid="assistant-draft-summary">
            {s.pipelines.map((p) => (
              <p key={p.id}>
                <b>{p.name}</b> <span className="dim">({p.id})</span>: {p.steps} step{p.steps === 1 ? "" : "s"}.{p.warnings.length > 0 && <span className="dim"> Warnings: {p.warnings.join("; ")}.</span>}
              </p>
            ))}
            {s.connectors.length > 0 && <p>New connectors: {s.connectors.map((c) => `${c.name} (${c.type})`).join(", ")}.</p>}
            <ProgramsToApprove list={s.programs ?? []} />
            {s.presets.length > 0 && <p>New presets: {s.presets.join(", ")}.</p>}
            {s.secrets.length > 0 && <p>Secrets to set after importing: {s.secrets.map((x) => `${x.name} (${x.scope} ${x.id})`).join(", ")}.</p>}
            <p>It arrives stopped{projectName ? `, in ${projectName}` : ""}.</p>
            {!projectName && !imported && <ProjectChoiceField c={into} />}
          </div>
        )}
        {imported ? (
          <div className="small ok-text" data-testid="assistant-draft-imported">
            Imported{imported.project ? ` into ${imported.project}` : ""}, stopped: {imported.pipelines.join(", ")}.
          </div>
        ) : (
          <div className="row as-actions">
            <button className="small" disabled={busy} onClick={() => onDraft("check", e)} title="Checks the file again, e.g. after you edited it">
              Check again
            </button>
            <button className="small primary" data-testid="assistant-draft-import" disabled={busy || !d.ok || !into.choice} onClick={() => onDraft("import", e, into.choice!)}>
              Import
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
