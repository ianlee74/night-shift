import type { Store } from "./store.js";

/**
 * Every pipeline belongs to a project. Run at start, after the GitHub repos move (which already
 * gives pipelines that used a connection's repos a project of their own): any pipeline still in no
 * project, or in one that no longer exists, goes into "My pipelines" (made when needed, with no
 * boundary, so the pipeline reaches what it reached before).
 */
export const LOOSE_PROJECT = { id: "my-pipelines", name: "My pipelines" };

export function migrateLoosePipelines(store: Store, log: (m: string) => void = () => {}): void {
  const projects = new Set(store.listConfig("project").map((p) => p.id));
  const loose = store.listConfig("pipeline").filter((p) => !p.project || !projects.has(p.project));
  if (!loose.length) return;
  let id = LOOSE_PROJECT.id;
  const named = store.listConfig("project").find((p) => p.name === LOOSE_PROJECT.name && !p.workspace);
  if (named) id = named.id;
  else {
    for (let n = 2; projects.has(id); n++) id = `${LOOSE_PROJECT.id}-${n}`;
    store.putConfig("project", { id, name: LOOSE_PROJECT.name, description: "Pipelines made before every pipeline had a project. Move them to another project, or rename this one." });
  }
  store.tx(() => {
    for (const p of loose) store.putConfig("pipeline", { ...p, project: id });
  });
  log(`Every pipeline now has a project: ${loose.map((p) => p.id).join(", ")} went into "${LOOSE_PROJECT.name}" (${id}).`);
}
