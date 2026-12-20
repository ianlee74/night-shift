import { describe, expect, it } from "vitest";
import { sampleRequirements } from "../src/core/sample-requirements.js";
import { SAMPLES } from "../src/core/samples.js";
import { requirementSections } from "../src/renderer/pages/pipeline/sample-requirements-view.js";
import type { SampleInfo } from "../src/shared/samples.js";

const info = (id: string): SampleInfo => {
  const s = SAMPLES.find((x) => x.id === id)!;
  return { id, title: s.title, summary: s.summary, description: s.description, team: s.team, order: s.order, version: s.version, advanced: s.advanced, needs: s.needs, inputs: s.inputs, yaml: s.yaml, codeHost: sampleRequirements(s) };
};
const section = (list: ReturnType<typeof requirementSections>, heading: string) => list.find((x) => x.heading === heading);

describe("requirementSections", () => {
  it("sdlc-spec lists its connections, where it works and its labels", () => {
    const list = requirementSections(info("sdlc-spec"), ["Build, close or wait?", "Write the spec"]);
    const conns = section(list, "Connections")!;
    expect(conns.items.map((i) => i.name)).toEqual(["GitHub connection (GitHub)", "An AI provider"]);
    expect(conns.items[1]!.text).toBe("Its AI steps: Build, close or wait?, Write the spec.");
    const where = section(list, "Where it works")!;
    expect(where.items.map((i) => i.name)).toEqual(["Repo", "Local checkout"]);
    expect(where.items[0]!.text).toContain("to push branches and open pull requests");
    const labels = section(list, "Labels on the repo")!;
    expect(labels.items.map((i) => i.name)).toContain("stage:intent-ready");
    expect(labels.note).toContain("Setup…");
    expect(section(list, "Issue types")).toBeUndefined();
  });

  it("issue-to-pr lists its label and its settings with a default", () => {
    const list = requirementSections(info("issue-to-pr"), ["Build it"]);
    const ready = section(list, "Labels on the repo")!.items.find((i) => i.name === "ready")!;
    expect(ready.text).toContain("Label that starts it");
    const settings = section(list, "Settings with a default")!;
    expect(settings.items[0]).toMatchObject({ name: "Label that starts it" });
    expect(settings.note).toContain("Not asked");
  });

  it("folder-summarizer has no labels section", () => {
    const list = requirementSections(info("folder-summarizer"), ["Summarize"]);
    expect(section(list, "Labels on the repo")).toBeUndefined();
    expect(section(list, "Where it works")!.items[0]!.name).toBe("Folder to watch");
  });

  it("gives nothing when there is nothing to gather", () => {
    expect(requirementSections({ inputs: [], codeHost: [] }, [])).toEqual([]);
  });
});
