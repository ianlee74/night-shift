import { describe, expect, it } from "vitest";
import { sampleRequirements } from "../src/core/sample-requirements.js";
import { SAMPLES } from "../src/core/samples.js";

const need = (id: string) => sampleRequirements(SAMPLES.find((s) => s.id === id)!);

describe("sampleRequirements", () => {
  it("sdlc-spec lists its labels on the GitHub connection, each with what it is for", () => {
    const needs = need("sdlc-spec");
    for (const name of ["stage:intent-ready", "sdlc:running", "review:design"]) {
      const n = needs.find((x) => x.name === name);
      expect(n, name).toBeTruthy();
      expect(n!.kind).toBe("label");
      expect(n!.connection).toBe("GitHub connection");
      expect(n!.description.length).toBeGreaterThan(0);
      expect(n!.usedBy.length).toBeGreaterThan(0);
      expect(n!.usedBy).not.toContain("Pipeline file");
    }
    expect(needs.find((x) => x.name === "sdlc:running")!.usedBy).toContain("Add sdlc:running");
  });

  it("issue-to-pr lists the label its setting names", () => {
    const n = need("issue-to-pr").find((x) => x.name === "ready");
    expect(n).toMatchObject({ kind: "label", setting: "Label that starts it", connection: "GitHub connection" });
  });

  it("a Slack-only sample has no needs", () => {
    expect(need("support-reply-drafts")).toEqual([]);
    expect(need("folder-summarizer")).toEqual([]);
  });

  it("every need of every sample is declared, with a description of at most 100 characters", () => {
    for (const s of SAMPLES)
      for (const n of sampleRequirements(s)) {
        expect(n.description, `${s.id}: ${n.name}`).not.toMatch(/^Used by /);
        expect(n.description.length, `${s.id}: ${n.name}`).toBeLessThanOrEqual(100);
        expect(n.name, `${s.id}`).not.toContain("__input_");
      }
  });
});
