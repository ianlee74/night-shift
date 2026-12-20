import { describe, expect, it } from "vitest";
import { parseSample, SAMPLES, updateFor, type Sample } from "../src/core/samples.js";

/** updateFor: when a pipeline is told that a newer version of its sample is out (#315). */

/** The bundled samples with some at another version. */
const at = (versions: Record<string, number>): Sample[] =>
  SAMPLES.map((s) => (versions[s.id] ? { ...parseSample(s.id, s.yaml.replace(/^ {2}version: \d+$/m, `  version: ${versions[s.id]}`)) } : s));
const steps = (id: string) => SAMPLES.find((s) => s.id === id)!.doc.pipelines[0].steps.map((x: any) => ({ id: x.id, kind: x.kind }));
const made = (sample: string, version: number) => ({ id: "mine", steps: steps(sample), origin: { sample, version } });

describe("updateFor", () => {
  it("says nothing when the pipeline is at the sample's version", () => {
    expect(updateFor(made("folder-summarizer", 1), SAMPLES, {})).toBeNull();
  });

  it("offers an upgrade when the sample has a higher version than the origin", () => {
    expect(updateFor(made("folder-summarizer", 1), at({ "folder-summarizer": 3 }), {})).toEqual({ sample: "folder-summarizer", title: "Folder summarizer", from: 1, to: 3, upgrade: true });
  });

  it("says nothing when the app's sample is older than the origin, or the sample is gone", () => {
    expect(updateFor(made("folder-summarizer", 4), at({ "folder-summarizer": 3 }), {})).toBeNull();
    expect(updateFor({ id: "mine", steps: [], origin: { sample: "gone", version: 1 } }, SAMPLES, {})).toBeNull();
  });

  it("without an origin, offers only New from latest, and only once the sample has changed", () => {
    const legacy = { id: "mine", steps: steps("folder-summarizer") };
    expect(updateFor(legacy, SAMPLES, {})).toBeNull();
    expect(updateFor(legacy, at({ "folder-summarizer": 2 }), {})).toEqual({ sample: "folder-summarizer", title: "Folder summarizer", from: null, to: 2, upgrade: false });
    expect(updateFor({ id: "mine", steps: [] }, at({ "folder-summarizer": 2 }), {})).toBeNull();
  });

  it("is hidden once dismissed for that version, and back for a newer one", () => {
    const list = at({ "folder-summarizer": 2 });
    expect(updateFor(made("folder-summarizer", 1), list, { mine: 2 })).toBeNull();
    expect(updateFor(made("folder-summarizer", 1), list, { mine: 1 })).toMatchObject({ to: 2 });
    expect(updateFor(made("folder-summarizer", 1), at({ "folder-summarizer": 3 }), { mine: 2 })).toMatchObject({ to: 3 });
  });

  it("gives the group of the SDLC samples", () => {
    expect(updateFor(made("sdlc-spec", 1), at({ "sdlc-spec": 2 }), {})).toMatchObject({ group: "sdlc", upgrade: true });
    expect(updateFor(made("folder-summarizer", 1), at({ "folder-summarizer": 2 }), {})).not.toHaveProperty("group");
  });
});
