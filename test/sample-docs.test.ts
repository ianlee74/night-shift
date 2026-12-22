import { describe, expect, it } from "vitest";
import { docsFor, SAMPLE_GROUPS, sampleOf, SAMPLES } from "../src/core/samples.js";
import { SAMPLE_DOC_FILES } from "../src/core/samples.generated.js";
import { parse } from "../src/shared/markdown.js";
import { SAMPLE_DIAGRAMS } from "../src/shared/sample-diagrams.js";
import { sdlcDiagram, sdlcDiagramProblems, sdlcLabels } from "../src/shared/sdlc-diagram.js";

/** The samples' documentation (samples/docs/) and the drawings that go with it, against the pipelines. */

const sdlc = () => structuredClone(SAMPLES.filter((s) => s.group === "sdlc").map((s) => s.doc));
const pipeline = (docs: any[], id: string) => docs.map((d) => d.pipelines[0]).find((p) => p.id === id);

describe("sample documentation", () => {
  it("belongs to a sample or group, and starts with a section, not a title", () => {
    const ids = [...SAMPLES, ...SAMPLE_GROUPS].map((x) => x.id);
    expect(new Set(ids).size, "a sample and a group share an id").toBe(ids.length);
    for (const d of SAMPLE_DOC_FILES) {
      expect(ids).toContain(d.id);
      const blocks = parse(d.text);
      expect(blocks[0], d.id).toMatchObject({ t: "h", level: 2 });
      expect(blocks.some((b) => b.t === "h" && b.level === 1), d.id).toBe(false);
    }
    for (const id of Object.keys(SAMPLE_DIAGRAMS)) expect(SAMPLE_DOC_FILES.map((d) => d.id), `the drawing "${id}" needs documentation to go with`).toContain(id);
  });

  it("covers every label the SDLC set uses", () => {
    const text = SAMPLE_GROUPS.find((g) => g.id === "sdlc")!.docs!;
    for (const l of sdlcLabels(sdlc()).keys()) expect(text, l).toContain(`| \`${l}\` |`);
  });
});

describe("a pipeline's documentation", () => {
  const steps = (id: string) => structuredClone(SAMPLES.find((s) => s.id === id)!.doc.pipelines[0].steps) as { id: string; kind: string }[];

  it("is found from its steps, for every sample", () => {
    for (const s of SAMPLES) expect(sampleOf({ steps: steps(s.id) })?.id, s.id).toBe(s.id);
    // Two samples that are nearly the same would show each other's documentation after a few edits.
    for (const a of SAMPLES)
      for (const b of SAMPLES) {
        if (a === b) continue;
        const other = new Set(steps(b.id).map((x) => `${x.kind}:${x.id}`));
        const own = steps(a.id);
        expect(own.filter((x) => other.has(`${x.kind}:${x.id}`)).length / own.length, `${a.id} and ${b.id} share too many steps`).toBeLessThan(0.7);
      }
  });

  it("is the group's for the SDLC samples, with all seven files for the drawing", () => {
    for (const s of SAMPLES.filter((x) => x.group === "sdlc")) {
      const d = docsFor({ steps: steps(s.id) })!;
      expect(d.id).toBe("sdlc");
      expect(d.yamls).toHaveLength(7);
    }
  });

  it("stays through added and removed steps, until most of the sample is gone", () => {
    const own = steps("sdlc-intent");
    // An SDLC 3 from an earlier version, with two thirds of today's steps.
    expect(sampleOf({ steps: steps("sdlc-build").slice(0, 17) })?.id).toBe("sdlc-build");
    expect(docsFor({ steps: [...own.slice(2), { id: "mine", kind: "ask" }, { id: "more", kind: "action" }] })?.id).toBe("sdlc");
    expect(docsFor({ steps: own.slice(0, 4) })).toBeNull();
    expect(docsFor({ steps: [] })).toBeNull();
  });
});

describe("the SDLC drawing", () => {
  it("matches the pipelines (change src/shared/sdlc-diagram.ts with them)", () => {
    expect(sdlcDiagramProblems(sdlc())).toEqual([]);
  });

  it("shows every label and pipeline", () => {
    const svg = sdlcDiagram(sdlc());
    for (const l of sdlcLabels(sdlc()).keys()) expect(svg, l).toContain(l);
    for (const s of SAMPLES.filter((x) => x.group === "sdlc")) expect(svg).toContain(s.doc.pipelines[0].name);
    expect(svg).not.toMatch(/NaN|undefined|\$\{/);
  });

  it("notices a new step, a step that's gone, and a label change it doesn't show", () => {
    const added = sdlc();
    pipeline(added, "sdlc-build").steps.push({ id: "extra", kind: "action", tool: "comment", input: {} });
    expect(sdlcDiagramProblems(added)).toEqual(['sdlc-build: the step "extra" is in no box']);

    const gone = sdlc();
    const spec = pipeline(gone, "sdlc-spec");
    spec.steps = spec.steps.filter((s: any) => s.id !== "open-pr");
    expect(sdlcDiagramProblems(gone)).toEqual(['sdlc-spec: a box names the step "open-pr", which the pipeline doesn\'t have']);

    const label = sdlc();
    Object.assign(pipeline(label, "sdlc-intent").steps.find((s: any) => s.id === "set-type"), { tool: "add_labels", input: { labels: ["sdlc"] } });
    expect(sdlcDiagramProblems(label)).toEqual(['sdlc-intent: "Set the issue type" doesn\'t show the labels added: sdlc']);
  });
});
