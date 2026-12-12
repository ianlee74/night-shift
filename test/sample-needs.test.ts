import { describe, expect, it } from "vitest";
import { sampleChips } from "../src/renderer/pages/pipeline/sample-needs.js";
import { SAMPLES } from "../src/core/samples.js";
import type { SampleInput } from "../src/shared/samples.js";

const slackIn = { id: "slack", kind: "connection", label: "Slack", types: ["slack"] } as SampleInput;
const hostIn = { id: "host", kind: "connection", label: "Host", codeHost: true } as SampleInput;
const fits = (i: SampleInput, c: { type: string }) => (i.codeHost ? c.type === "github" : !!i.types?.includes(c.type));
const ctx = (types: string[], hasProvider = true) => ({ hasProvider, connections: types.map((type) => ({ type })), fits });

describe("sampleChips", () => {
  it("does not throw with two connections when the first doesn't fit (#182)", () => {
    const s = { needs: ["A Slack connection"], inputs: [slackIn] };
    expect(sampleChips(s, ctx(["folder", "slack"]))).toEqual([{ text: "A Slack connection", met: true }]);
  });

  it("is unmet when no connection fits", () => {
    const s = { needs: ["A Slack connection"], inputs: [slackIn] };
    expect(sampleChips(s, ctx(["folder", "folder", "github"]))[0]!.met).toBe(false);
    expect(sampleChips(s, ctx([]))[0]!.met).toBe(false);
  });

  it("pairs each connection need with its own input", () => {
    const s = { needs: ["A Slack connection", "A GitHub connection"], inputs: [slackIn, hostIn] };
    expect(sampleChips(s, ctx(["github", "slack"])).map((c) => c.met)).toEqual([true, true]);
    expect(sampleChips(s, ctx(["slack"])).map((c) => c.met)).toEqual([true, false]);
  });

  it("shows no mark for a connection need without an input", () => {
    expect(sampleChips({ needs: ["A Slack connection"], inputs: [] }, ctx(["slack", "folder"]))).toEqual([{ text: "A Slack connection", met: null }]);
  });

  it("marks the AI provider and leaves other needs unmarked", () => {
    const s = { needs: ["An AI provider", "A folder", "A repo with its local checkout"], inputs: [] };
    expect(sampleChips(s, ctx([], true)).map((c) => c.met)).toEqual([true, null, null]);
    expect(sampleChips(s, ctx([], false)).map((c) => c.met)).toEqual([false, null, null]);
  });

  it("works for every real sample with 0, 1 and 3 connections", () => {
    for (const s of SAMPLES)
      for (const types of [[], ["folder"], ["folder", "slack", "github"]]) {
        const chips = sampleChips(s, ctx(types));
        expect(chips).toHaveLength(s.needs.length);
      }
  });
});
