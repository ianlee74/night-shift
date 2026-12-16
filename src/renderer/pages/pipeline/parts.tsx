import { useState } from "react";
import { Field } from "../../components";
import { call, useCall, useProject } from "../../lib";

export { slugId } from "./slug";

/** Puts pipelines just made (imported, designed) in a project. */
export async function putInProject(project: string, made: { pipelines?: string[] }): Promise<void> {
  for (const id of made.pipelines ?? []) {
    const config = await call<{ project?: string }>("pipeline.show", { id });
    if (config.project !== project) await call("pipeline.put", { config: { ...config, project } });
  }
}

/**
 * Where a new pipeline goes. Every pipeline belongs to a project: an existing one (the one chosen
 * in the side menu, or the only one, to start with), or, when there are none yet, a new one by name.
 */
export type ProjectChoice = { id: string } | { name: string };

export function useProjectChoice(o: { changeable?: boolean } = {}) {
  const scope = useProject();
  // Its own copy of the list, so "not loaded yet" is never read as "there are none".
  const list = useCall<{ id: string; name: string }[]>("project.list", {}, ["config.changed"]);
  // Changeable: the project being looked at is only where the choice starts.
  const [picked, setId] = useState(o.changeable ? (scope.id ?? "") : "");
  const [name, setName] = useState("My pipelines");
  const projects = list.data ?? [];
  const loaded = list.data !== null;
  const none = loaded && projects.length === 0;
  // Worked out on every render: the project being looked at (unless changeable), else the one picked here, else the only one.
  const id = (o.changeable ? null : scope.id) ?? (projects.some((p) => p.id === picked) ? picked : projects.length === 1 ? projects[0]!.id : "");
  const choice: ProjectChoice | null = !loaded ? null : none ? (name.trim() ? { name: name.trim() } : null) : id ? { id } : null;
  return { scope, projects, id, setId, name, setName, none, loaded, choice };
}

/** The project's id, making the project first when the choice is a new one. */
export async function projectFor(choice: ProjectChoice): Promise<string> {
  if ("id" in choice) return choice.id;
  const base =
    choice.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "project";
  const all = await call<{ id: string; name: string }[]>("project.list");
  const same = all.find((p) => p.name.trim().toLowerCase() === choice.name.toLowerCase());
  if (same) return same.id;
  const taken = new Set(all.map((p) => p.id));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  await call("project.put", { config: { id, name: choice.name } });
  return id;
}

/** The Project field of anything that makes a pipeline. */
export function ProjectChoiceField({ c }: { c: ReturnType<typeof useProjectChoice> }) {
  if (!c.loaded) return null;
  if (c.scope.id)
    return (
      <p className="small dim" data-testid="new-project-scope">
        It goes in <b>{c.scope.name}</b>, the project you are looking at.
      </p>
    );
  if (c.none)
    return (
      <Field label="Project" help="Every pipeline belongs to a project. This makes one; give it repos, folders and limits later in Projects → Settings.">
        <input value={c.name} onChange={(e) => c.setName(e.target.value)} placeholder="Name of a new project" data-testid="new-project-name" />
      </Field>
    );
  return (
    <Field label="Project" help="Every pipeline belongs to a project. Its repos, folders and limits are in Projects → Settings.">
      <select value={c.id} onChange={(e) => c.setId(e.target.value)} data-testid="new-project">
        <option value="" disabled>
          Pick a project
        </option>
        {c.projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </Field>
  );
}
