import { describe, expect, it } from "vitest";
import { graphOf, scheduled, Trigger, type PipelineConfig } from "../src/core/graph.js";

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

describe("AI trigger kind", () => {
  const ai = { id: "idea", kind: "ai", everySec: 3600, prompt: "Ideas for {{day}}" };
  it("accepts prompt, model and perRun", () => {
    const t = Trigger.parse({ ...ai, model: "anthropic/claude-sonnet-5-5", perRun: 50 });
    expect(t.kind).toBe("ai");
    expect(t.prompt).toBe("Ideas for {{day}}");
    expect(t.perRun).toBe(50);
  });
  it("rejects perRun over 50 or under 1", () => {
    expect(Trigger.safeParse({ ...ai, perRun: 51 }).success).toBe(false);
    expect(Trigger.safeParse({ ...ai, perRun: 0 }).success).toBe(false);
  });
  it("adds no new keys to other kinds", () => {
    const t = Trigger.parse(trigger);
    expect("prompt" in t).toBe(false);
    expect("model" in t).toBe(false);
    expect("perRun" in t).toBe(false);
  });
  it("scheduled() is true for schedule and ai only", () => {
    expect(scheduled({ kind: "schedule" })).toBe(true);
    expect(scheduled({ kind: "ai" })).toBe(true);
    expect(scheduled({ kind: "connector" })).toBe(false);
  });
});
