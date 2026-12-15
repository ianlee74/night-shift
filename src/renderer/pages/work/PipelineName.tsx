import type { PipelineLite } from "./types.js";

/** The pipeline's name on an item's panel: a link that opens it when it is known and can be opened, plain text otherwise. */
export function PipelineName({ id, pipeline, onOpen }: { id: string; pipeline?: PipelineLite; onOpen?(id: string): void }) {
  if (!pipeline || !onOpen) return <span className="wk-soft">{pipeline?.name ?? id}</span>;
  return (
    <button type="button" className="link wk-pipeline" title={`Open pipeline ${pipeline.name}`} data-testid="work-pipeline-link" onClick={() => onOpen(id)}>
      {pipeline.name}
    </button>
  );
}
