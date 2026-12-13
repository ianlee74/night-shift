import { CodeBlock } from "../Markdown";
import { PipelineDiagram } from "./PipelineDiagram";
import { readSketch } from "./sketch";

export { SKETCH_LANG } from "./sketch";

/** The Assistant's renderer for a `night-shift-pipeline` fence: the diagram, with the YAML under it. A sketch that doesn't read stays a plain code block (null). */
export function sketchBlock(text: string) {
  const p = readSketch(text);
  if (!p) return null;
  return (
    <div className="as-sketch" data-testid="assistant-sketch">
      <PipelineDiagram pipeline={p} title={`Sketch: ${p.name ?? "pipeline"}`} caption="sketch · not saved · not checked" testid="assistant-sketch-diagram" />
      <details className="as-sketch-yaml">
        <summary>Show as YAML</summary>
        <CodeBlock lang="yaml" text={text} />
      </details>
    </div>
  );
}
