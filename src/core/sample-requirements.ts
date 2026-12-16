import type { SampleCodeHostNeed } from "../shared/samples.js";
import type { PipelineConfig } from "./graph.js";
import { requirementsOf, type ConnectorInfo } from "./requirements.js";
import { fillPlaceholders, type Sample } from "./samples.js";

/**
 * The labels and issue types a sample's pipeline needs on the repo it works on. The sample is filled with
 * stand-ins (its connection inputs by their own ids, repos as owner/repo, text inputs as markers that are
 * swapped for their defaults) and read like any pipeline; it is not validated, so a stand-in can't fail it.
 */
export function sampleRequirements(sample: Sample): SampleCodeHostNeed[] {
  const marker = (id: string) => `__input_${id}__`;
  const values: Record<string, unknown> = {};
  for (const i of sample.inputs) values[i.id] = i.kind === "connection" ? i.id : i.kind === "repo" ? "owner/repo" : i.kind === "text" ? marker(i.id) : i.id;
  const doc = fillPlaceholders(sample.doc, values) as any;
  const first = doc?.pipelines?.[0];
  if (!first) return [];
  const pipeline = {
    ...first,
    triggers: first.triggers ?? [],
    steps: (first.steps ?? []).map((s: any) => ({ ...s, rules: s.rules ?? [] })),
    edges: first.edges ?? [],
    retries: first.retries ?? [],
  } as PipelineConfig;

  const connectors: ConnectorInfo[] = [
    ...sample.inputs.filter((i) => i.kind === "connection").map((i) => ({ id: i.id, type: i.codeHost ? "github" : (i.types?.[0] ?? "github") })),
    ...((doc.connectors ?? []) as { id: string; type: string }[]).map((c) => ({ id: c.id, type: c.type })),
  ];
  const labelOf = (id: string) => sample.inputs.find((i) => i.id === id)?.label ?? id;
  const textInputs = sample.inputs.filter((i) => i.kind === "text");

  const out: SampleCodeHostNeed[] = [];
  for (const n of requirementsOf(pipeline, connectors)) {
    if (n.unresolved || /\{\{[^}]*\}\}/.test(n.name)) continue;
    let name = n.name;
    let setting: string | undefined;
    const whole = textInputs.find((i) => marker(i.id) === name);
    if (whole) {
      name = whole.default ?? "";
      setting = whole.label;
    } else {
      for (const i of textInputs) name = name.split(marker(i.id)).join(i.default ?? "");
    }
    if (!name) continue;
    out.push({
      kind: n.kind,
      name,
      connection: labelOf(n.connector),
      description: n.description?.trim() || `Used by ${n.usedBy.filter((u) => u !== "Pipeline file").join(", ")}`,
      usedBy: n.usedBy.filter((u) => u !== "Pipeline file"),
      ...(setting ? { setting } : {}),
    });
  }
  return out;
}
