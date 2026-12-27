import { createHash } from "node:crypto";
import { stableJson } from "./graph.js";

/**
 * Sample versions: every sample says which version it is (`sample.version`), and samples/versions.json
 * records each one's version and a hash of what runs, so a change made without raising the version is caught
 * by `npm run samples`.
 */

export interface VersionRecord {
  [id: string]: { version: number; hash: string };
}

interface Hashable {
  id: string;
  version: number;
  doc: any;
}

const without = (o: any, keys: string[]) => {
  if (!o || typeof o !== "object" || Array.isArray(o)) return o;
  const out = { ...o };
  for (const k of keys) delete out[k];
  return out;
};

/**
 * A short hash of the parts of a sample that decide what runs and what setup asks: the pipeline's
 * triggers, steps, lines, retries, limits, requirements and sub-pipelines, the sample's own connections
 * and its questions. Titles, descriptions, customization notes, names, box positions and formatting don't count.
 */
export function sampleHash(sample: Pick<Hashable, "doc">): string {
  const doc = sample.doc ?? {};
  const p = doc.pipelines?.[0] ?? {};
  const pipeline = {
    triggers: (p.triggers ?? []).map((t: any) => without(t, ["x", "y", "description", "customizationNote"])),
    steps: (p.steps ?? []).map((s: any) => without(s, ["x", "y", "description", "customizationNote"])),
    edges: p.edges ?? [],
    retries: p.retries,
    maxItems: p.maxItems,
    requirements: p.requirements,
    subpipelines: (p.subpipelines ?? []).map((s: any) => without(s, ["x", "y"])),
  };
  const body = { pipeline, connectors: doc.connectors ?? [], inputs: doc.sample?.inputs ?? [] };
  return createHash("sha256").update(stableJson(body)).digest("hex").slice(0, 16);
}

/** Checks the samples against the record: the new record, and what is wrong (a change without a version raise, or a version that went down). */
export function checkVersions(record: VersionRecord, samples: Hashable[]): { record: VersionRecord; problems: string[] } {
  const next: VersionRecord = {};
  const problems: string[] = [];
  for (const s of [...samples].sort((a, b) => a.id.localeCompare(b.id))) {
    const hash = sampleHash(s);
    const was = record[s.id];
    if (!was || s.version > was.version) next[s.id] = { version: s.version, hash };
    else if (s.version < was.version) {
      problems.push(`samples/${s.id}.yaml: sample.version went down from ${was.version} to ${s.version}`);
      next[s.id] = was;
    } else {
      if (was.hash !== hash) problems.push(`samples/${s.id}.yaml changed: raise sample.version (it is ${s.version})`);
      next[s.id] = was;
    }
  }
  return { record: next, problems };
}
