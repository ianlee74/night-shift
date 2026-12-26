import { useState } from "react";
import { Err, Field } from "../../components";
import { call, cls, useAction, useProject } from "../../lib";
import { ProjectImport } from "./wizard/ProjectImport";
import { type Project, slug, services, hue } from "./project-model";

/** Projects: a card per project, and New project. */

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
