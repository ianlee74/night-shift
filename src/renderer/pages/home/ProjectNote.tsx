import { GRID_STAGES, type GridRow, type UsageSummary } from "../../../shared/ui";
import { useCall, useNow, useProject } from "../../lib";
import { projectRowIcon } from "../../project-avatar";
import "./project-note.css";

/**
 * What the read-only views share when one project is chosen in the side menu: the line that says
 * so (with the way back to all projects), and that project's totals.
 */

/** "Showing <project>" with "Show all projects". Nothing when all projects are shown. */
export function ProjectNote() {
  const project = useProject();
  if (!project.id) return null;
  return (
    <p className="project-scope small" data-testid="project-scope">
      <span className="dim">Showing</span>
      <b>{project.name}</b>
      <button className="link" onClick={() => project.set(null)} data-testid="project-scope-all" title="Other projects' pipelines and work are hidden here.">
        Show all projects
      </button>
    </p>
  );
}

/**
 * The name of a pipeline's project, for telling rows apart while all projects are shown. Null
 * when one project is chosen, when there are no projects, or when the pipeline has none.
 */
export function useProjectLabel(): (pipeline: string | null | undefined) => string | null {
  const project = useProject();
  const on = project.id === null && project.projects.length > 0;
  return (pipeline) => (on ? (project.of(pipeline)?.name ?? null) : null);
}

/** A small dim label naming a pipeline's project, beside the pipeline. Nothing when `useProjectLabel` has no name. */
export function ProjectTag({ pipeline }: { pipeline: string | null | undefined }) {
  const name = useProjectLabel()(pipeline);
  if (!name) return null;
  return (
    <span className="proj-tag" data-testid="project-tag" title={`Project: ${name}`}>
      {name}
    </span>
  );
}

/** The project's icon (or initials) before a pipeline's name. Nothing when `projectRowIcon` has none. */
export function ProjectIcon({ pipeline }: { pipeline: string | null | undefined }) {
  return projectRowIcon(useProject(), pipeline);
}

/** The totals line's figures;"done today" is null while it loads. */
export interface ScopedTotals {
  active: number;
  needsYou: number;
  failed24h: number;
  done24h: number | null;
}

const DAY = 86_400_000;

/**
 * The chosen project's totals, from the grid's rows (active, waiting on you, failed today) and the
 * engine's count of items finished in the last 24 hours. Null when all projects are shown: then
 * the engine's own totals apply.
 */
export function useProjectTotals(rows: GridRow[] | null | undefined): ScopedTotals | null {
  const project = useProject();
  // "Done today" has no cell in the grid; the usage summary counts finished items for a project.
  const now = useNow(60_000);
  const done = useCall<UsageSummary>(project.id ? "usage.summary" : null, { from: now - DAY, to: now + DAY, by: "pipeline", project: project.id }, ["work.changed", "app.ready"]);
  if (!project.id) return null;
  const t: ScopedTotals = { active: 0, needsYou: 0, failed24h: 0, done24h: done.data?.totals.completed ?? null };
  for (const r of rows ?? []) {
    if (!project.has(r.pipeline)) continue;
    for (const st of GRID_STAGES) {
      const n = r.cells[st]?.count ?? 0;
      if (st === "failed") t.failed24h += n;
      else {
        t.active += n;
        if (st === "needs_you") t.needsYou += n;
      }
    }
  }
  return t;
}
