import { Err } from "../../components";
import { useCall, useNav, useProject } from "../../lib";
import { connectionsOf, type SeedPipeline } from "../../../shared/workspace";
import { CONFIG } from "./project-model";

/** The pipelines that use a connection, each opening on click: one project's, or every project's with the project named. */
export function UsedByPipelines({ connector, project }: { connector: string; project?: string }) {
  const list = useCall<(SeedPipeline & { id: string; name: string; project?: string })[]>("pipeline.list", {}, CONFIG);
  const nav = useNav();
  const { projects } = useProject();
  const used = (list.data ?? []).filter((p) => (!project || p.project === project) && connectionsOf(p).has(connector)).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div data-testid="used-by">
      <h3 className="pj-sub">Used by{list.data ? ` (${used.length})` : ""}</h3>
      <Err error={list.error} />
      {!list.data && !list.error && <span className="small dim">Loading…</span>}
      {list.data && !used.length && <span className="small dim">{project ? "None of this project's pipelines use it." : "No pipelines use it."}</span>}
      {used.length > 0 && (
        <ul className="pj-checks" aria-label="Pipelines that use it">
          {used.map((p) => (
            <li key={p.id}>
              <button className="link" onClick={() => nav.go("pipelines", { id: p.id })} data-testid={`used-by-${p.id}`}>
                {p.name}
              </button>
              {!project && p.project && <span className="small dim"> · {projects.find((x) => x.id === p.project)?.name ?? p.project}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
