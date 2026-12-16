import { describe, expect, it } from "vitest";
import { graphOf, Trigger, type PipelineConfig } from "../src/core/graph.js";

const trigger = { id: "t", kind: "connector", connector: "github", query: { search: "repo:a/b" } };

describe("trigger description", () => {
  it("is accepted up to 500 characters", () => {
    expect(Trigger.safeParse({ ...trigger, description: "Watches the repo for new issues." }).success).toBe(true);
    expect(Trigger.safeParse({ ...trigger, description: "x".repeat(500) }).success).toBe(true);
  });
  it("is rejected over 500 characters", () => {
    expect(Trigger.safeParse({ ...trigger, description: "x".repeat(501) }).success).toBe(false);
  });
  it("is not part of the graph", () => {
    const pipe = (description?: string) => ({ id: "p", name: "P", running: false, triggers: [Trigger.parse({ ...trigger, ...(description ? { description } : {}) })], steps: [], edges: [], retries: [] }) as unknown as PipelineConfig;
    expect(graphOf(pipe("one"))).toEqual(graphOf(pipe("two")));
    expect(graphOf(pipe("one"))).toEqual(graphOf(pipe()));
  });
});
