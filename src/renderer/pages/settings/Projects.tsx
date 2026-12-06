import { useState } from "react";
import { Err, Field } from "../../components";
import { call, useAction, useCall, useNav, useProject } from "../../lib";

/**
 * Settings → Projects. A project groups pipelines and workers, and can have its own budgets and
 * notice destination. The switcher at the top of the side menu shows one project everywhere.
 */

interface Project {
  id: string;
  name: string;
  description?: string;
}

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

export function ProjectsTab() {
  const nav = useNav();
  const scope = useProject();
  const projects = useCall<Project[]>("project.list", {}, CONFIG);
  const pipelines = useCall<{ id: string; name: string; project?: string }[]>("pipeline.list", {}, CONFIG);
  const workers = useCall<{ id: string; name: string; project?: string }[]>("worker.list", {}, CONFIG);
  const budgets = useCall<{ budgets?: { scope: string; target?: string }[] } | { scope: string; target?: string }[]>("budgets.list", {}, CONFIG);
  const act = useAction();
  const [name, setName] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const list = projects.data ?? [];
  const budgetList = Array.isArray(budgets.data) ? budgets.data : (budgets.data?.budgets ?? []);

  const add = () =>
    void act
      .run(() => call<Project>("project.put", { config: { id: slug(name, list.map((p) => p.id)), name: name.trim() } }))
      .then((made) => {
        if (made) setName("");
      });

  return (
    <div className="stack" data-testid="projects">
      <section className="card">
        <h2>Projects</h2>
        <p className="dim">
          A project groups pipelines and workers, and can have its own budgets and its own place for notices. Pick a project at the top of the side menu and Home, Work, Pipelines and Spend show only that
          project. Connectors and providers are shared by every project: a pipeline says what it uses of one (which GitHub repos, which Slack channel), and that is what its project uses.
        </p>
        <Err error={projects.error ?? act.error} />
        {list.length === 0 && <p className="quiet dim">No projects yet. Everything is shown together until you add one.</p>}
        {list.map((p) => {
          const pls = (pipelines.data ?? []).filter((x) => x.project === p.id);
          const ws = (workers.data ?? []).filter((x) => x.project === p.id);
          const bs = budgetList.filter((b) => b.scope === "project" && b.target === p.id);
          return (
            <ProjectRow
              key={p.id}
              p={p}
              counts={`${pls.length} pipeline${pls.length === 1 ? "" : "s"} · ${ws.length} worker${ws.length === 1 ? "" : "s"} · ${bs.length} budget${bs.length === 1 ? "" : "s"}`}
              showing={scope.id === p.id}
              removing={removing === p.id}
              busy={act.busy}
              onShow={() => scope.set(scope.id === p.id ? null : p.id)}
              onSave={(patch) => void act.run(() => call("project.put", { config: { ...p, ...patch } }))}
              onAskRemove={() => setRemoving(removing === p.id ? null : p.id)}
              onRemove={() =>
                void act
                  .run(() => call("project.remove", { id: p.id }))
                  .then(() => {
                    setRemoving(null);
                    if (scope.id === p.id) scope.set(null);
                  })
              }
            />
          );
        })}
        <form
          className="row proj-add"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) add();
          }}
        >
          <Field label="New project">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Website" data-testid="project-name" />
          </Field>
          <button className="primary" disabled={!name.trim() || act.busy} data-testid="project-add">
            Add project
          </button>
        </form>
      </section>
      <section className="card">
        <h2>Putting things in a project</h2>
        <ul className="proj-how dim">
          <li>
            A pipeline: open it in{" "}
            <button className="link" onClick={() => nav.go("pipelines")}>
              Pipelines
            </button>{" "}
            and choose its project. New pipelines join the project you are showing.
          </li>
          <li>
            A worker: choose its project in{" "}
            <button className="link" onClick={() => nav.go("settings", { tab: "workers" })}>
              Workers
            </button>
            . A worker with no project is shared by every project.
          </li>
          <li>
            A budget for a project:{" "}
            <button className="link" onClick={() => nav.go("settings", { tab: "budgets" })}>
              Budgets
            </button>
            . It counts every pipeline in the project.
          </li>
          <li>
            Where a project's notices go:{" "}
            <button className="link" onClick={() => nav.go("settings", { tab: "app" })}>
              App → Where to reach me
            </button>
            , on a notice limited to that project.
          </li>
        </ul>
      </section>
    </div>
  );
}

function ProjectRow(props: {
  p: Project;
  counts: string;
  showing: boolean;
  removing: boolean;
  busy: boolean;
  onShow(): void;
  onSave(patch: Partial<Project>): void;
  onAskRemove(): void;
  onRemove(): void;
}) {
  const { p } = props;
  const [name, setName] = useState(p.name);
  const [description, setDescription] = useState(p.description ?? "");
  const dirty = name.trim() !== p.name || description.trim() !== (p.description ?? "");
  return (
    <div className="proj-row" data-testid={`project-${p.id}`}>
      <div className="row">
        <input aria-label="Project name" value={name} onChange={(e) => setName(e.target.value)} className="proj-name" />
        <input aria-label="What it is" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What it is (optional)" className="grow" />
        <button disabled={!dirty || !name.trim() || props.busy} onClick={() => props.onSave({ name: name.trim(), description: description.trim() || undefined })}>
          Save
        </button>
        <button onClick={props.onShow} aria-pressed={props.showing} data-testid={`project-show-${p.id}`}>
          {props.showing ? "Showing · show all" : "Show only this"}
        </button>
        <button className="danger" onClick={props.onAskRemove}>
          Remove…
        </button>
      </div>
      <div className="small dim">
        <span className="mono">{p.id}</span> · {props.counts}
      </div>
      {props.removing && (
        <div className="proj-confirm" role="alert">
          <span>Remove {p.name}? Its pipelines and workers stay, with no project. Its budgets are removed.</span>
          <button className="danger" disabled={props.busy} onClick={props.onRemove} data-testid={`project-remove-${p.id}`}>
            Remove project
          </button>
          <button onClick={props.onAskRemove}>Keep it</button>
        </div>
      )}
    </div>
  );
}
