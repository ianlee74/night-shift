import path from "node:path";
import { fillSample, SAMPLES, type Sample } from "../../src/core/samples.js";

/** Plausible answers to a sample's questions, for tests: connections named after their type, paths under `base`. */
export function answersFor(sample: Sample, base = path.resolve("scratch")): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of sample.inputs) {
    if (i.kind === "connection") out[i.id] = i.codeHost ? "github" : i.types![0]!;
    else if (i.kind === "channel") out[i.id] = `#${i.id}`;
    else if (i.kind === "repo") out[i.id] = `org/${i.id.replace(/_/g, "-")}`;
    else if (i.kind === "checkout" || i.kind === "folder") out[i.id] = path.join(base, i.id);
    else out[i.id] = i.default ?? "x";
  }
  return out;
}

/** Every sample, filled with test answers: the pipeline file as it would be added. */
export function filledSamples() {
  return SAMPLES.map((s) => ({ id: s.id, sample: s, ...fillSample(s, answersFor(s), { pipelineTaken: () => false, connectorTaken: () => false }) }));
}
