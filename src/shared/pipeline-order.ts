/**
 * Pipeline rows in name order (A to Z), shared by the host and the page so they agree; and the same
 * rows grouped by project (projects A to Z, pipelines in no project last).
 */
interface Named {
  id: string;
  name?: string;
}

const key = (p: Named): string => p.name?.trim() || p.id;

/** Compares by name (case and accents ignored, numbers in natural order); the id breaks ties so the order is total. */
export function byPipelineName(a: Named, b: Named): number {
  const c = key(a).localeCompare(key(b), undefined, { sensitivity: "base", numeric: true });
  return c || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export interface ProjectGroup<T> {
  project: { id: string; name: string } | null;
  rows: T[];
}

/**
 * Groups rows by project. Projects are sorted by name (case and accents ignored, numbers in natural
 * order; the id breaks ties), rows in each group by `byPipelineName`, and rows in no project form a
 * `null` group last. Groups come only from the rows passed in, so none is empty.
 */
export function groupByProject<T extends Named>(rows: T[], projectOf: (id: string) => { id: string; name: string } | null): ProjectGroup<T>[] {
  const byId = new Map<string, ProjectGroup<T> & { project: { id: string; name: string } }>();
  const none: ProjectGroup<T> = { project: null, rows: [] };
  for (const r of rows) {
    const p = projectOf(r.id);
    if (!p) {
      none.rows.push(r);
      continue;
    }
    let g = byId.get(p.id);
    if (!g) byId.set(p.id, (g = { project: p, rows: [] }));
    g.rows.push(r);
  }
  const groups: ProjectGroup<T>[] = [...byId.values()].sort((a, b) => byPipelineName({ id: a.project.id, name: a.project.name }, { id: b.project.id, name: b.project.name }));
  if (none.rows.length) groups.push(none);
  for (const g of groups) g.rows.sort(byPipelineName);
  return groups;
}
