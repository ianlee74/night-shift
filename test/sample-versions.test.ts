import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkVersions, sampleHash, type VersionRecord } from "../src/core/sample-versions.js";
import { parseSample, SAMPLES } from "../src/core/samples.js";

const record: VersionRecord = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "samples", "versions.json"), "utf8"));
const base = SAMPLES.find((s) => s.id === "folder-summarizer")!;
const recordOf = (list: { id: string; version: number; doc: any }[]) => checkVersions({}, list).record;

/** The sample with its YAML text changed, parsed again. */
const edited = (from: string, to: string, version?: number) => {
  let yaml = base.yaml.replace(from, to);
  expect(yaml).not.toBe(base.yaml);
  if (version) yaml = yaml.replace(/^ {2}version: \d+$/m, `  version: ${version}`);
  return parseSample(base.id, yaml);
};
/** Words in a step's prompt, and what to change them to. */
const promptLine = "Summarize this file in five bullet points";
const promptEdit = "Summarize this file in three bullet points";

describe("sample versions", () => {
  it("gives every bundled sample a version", () => {
    for (const s of SAMPLES) expect(Number.isInteger(s.version) && s.version >= 1, s.id).toBe(true);
  });

  it("keeps samples/versions.json in step with the samples", () => {
    const r = checkVersions(record, SAMPLES);
    expect(r.problems).toEqual([]);
    expect(r.record).toEqual(record);
  });

  it("asks for a version raise when a step's prompt changes", () => {
    const changed = edited(promptLine, promptEdit);
    const r = checkVersions(recordOf([base]), [changed]);
    expect(r.problems).toEqual([`samples/${base.id}.yaml changed: raise sample.version (it is ${base.version})`]);
  });

  it("doesn't count cosmetic edits", () => {
    const rec = recordOf([base]);
    const cosmetic = [
      edited(base.doc.sample.description, "Something else entirely."),
      edited("nightShift: 3\n", "nightShift: 3\n# a comment\n"),
    ];
    // The pipeline's own description, a step's description and a box position.
    const p = JSON.parse(JSON.stringify(base.doc));
    p.pipelines[0].description = "changed";
    p.pipelines[0].name = "Renamed";
    p.pipelines[0].steps[0].description = "changed too";
    p.pipelines[0].steps[0].customizationNote = "ours";
    p.pipelines[0].steps[0].x = 12345;
    expect(sampleHash({ doc: p })).toBe(sampleHash(base));
    for (const c of cosmetic) expect(checkVersions(rec, [c]).problems).toEqual([]);
  });

  it("updates the record when the version goes up", () => {
    const changed = edited(promptLine, promptEdit, base.version + 1);
    const r = checkVersions(recordOf([base]), [changed]);
    expect(r.problems).toEqual([]);
    expect(r.record[base.id]).toEqual({ version: base.version + 1, hash: sampleHash(changed) });
  });

  it("reports a version that goes down", () => {
    const up = edited(promptLine, promptEdit, 3);
    const r = checkVersions(recordOf([up]), [base]);
    expect(r.problems).toEqual([`samples/${base.id}.yaml: sample.version went down from 3 to ${base.version}`]);
  });

  it("adds a new sample to the record and drops a removed one", () => {
    const other = SAMPLES.find((s) => s.id === "folder-organizer")!;
    const added = checkVersions(recordOf([base]), [base, other]);
    expect(Object.keys(added.record).sort()).toEqual([base.id, other.id].sort());
    const removed = checkVersions(added.record, [base]);
    expect(Object.keys(removed.record)).toEqual([base.id]);
    expect(removed.problems).toEqual([]);
  });
});
