import { call } from "../../lib";
import type { Role, Worker } from "./types";

/**
 * A pipeline's choice of workers: its own project's and the shared ones first, the other projects'
 * after (still selectable, so a pipeline that names one keeps working). With no project, all of them.
 */
export function byProject<W extends { project?: string }>(ws: W[], project: string | undefined): { near: W[]; other: W[] } {
  if (!project) return { near: ws, other: [] };
  return { near: ws.filter((w) => !w.project || w.project === project), other: ws.filter((w) => w.project && w.project !== project) };
}

/** The options of a worker pick, with the other projects' workers under their own group. */
export function WorkerOptions({ ws, project, label }: { ws: Worker[]; project?: string; label?(w: Worker): string }) {
  const { near, other } = byProject(ws, project);
  const opt = (w: Worker) => (
    <option key={w.id} value={w.id}>
      {label ? label(w) : w.name}
    </option>
  );
  return (
    <>
      {near.map(opt)}
      {other.length > 0 && <optgroup label="Other projects">{other.map(opt)}</optgroup>}
    </>
  );
}

/**
 * Picks a worker of one role, or none (the engine then takes any enabled one that accepts the work).
 * `project` is the pipeline's: its workers and the shared ones come first.
 */
export function WorkerSelect({ value, onChange, ws, role, none, label, project }: { value?: string; onChange(v?: string): void; ws: Worker[]; role: Role; none: string; label?: string; project?: string }) {
  const opts = ws.filter((w) => w.role === role);
  return (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)} aria-label={label}>
      <option value="">{none}</option>
      {value && !opts.some((w) => w.id === value) && <option value={value}>{value} (missing)</option>}
      <WorkerOptions ws={opts} project={project} label={(w) => `${w.name}${!w.enabled ? " (off)" : !w.automation ? " (Manual)" : ""}`} />
    </select>
  );
}

/** What "none" means for each role's pick. */
export const NONE_LABEL: Record<Exclude<Role, "triage">, string> = {
  builder: "Any builder that takes this kind",
  outlet: "Any outlet that handles the result",
  monitor: "Any monitor that handles it, else none",
};

/**
 * Puts just-made pipelines and workers in a project. The commands that make them (a template, an
 * import, the designer) take no project, so each config is read back and saved again with only its
 * project changed: automation stays as it arrived (off).
 */
export async function putInProject(project: string, made: { pipelines?: string[]; workers?: string[] }): Promise<void> {
  for (const [kind, ids] of [
    ["worker", made.workers ?? []],
    ["pipeline", made.pipelines ?? []],
  ] as const)
    for (const id of ids) {
      const config = await call<{ project?: string }>(`${kind}.show`, { id });
      if (config.project !== project) await call(`${kind}.put`, { config: { ...config, project } });
    }
}
