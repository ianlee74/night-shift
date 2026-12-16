import { describe, expect, it } from "vitest";
import { boxes } from "../src/renderer/pages/pipeline/boxes.js";
import type { Pipeline } from "../src/renderer/pages/pipeline/types.js";

const pipe = (p: Partial<Pipeline>) => ({ id: "p", name: "P", running: false, triggers: [], steps: [], edges: [], retries: [], ...p }) as unknown as Pipeline;

describe("box tooltips", () => {
  it("a trigger with a description shows it", () => {
    const [b] = boxes(pipe({ triggers: [{ id: "t", kind: "connector", connector: "github", description: " Takes labelled issues. " }] }));
    expect(b!.description).toBe("Takes labelled issues.");
  });
  it("a connector trigger without one is described from its settings", () => {
    const [b] = boxes(pipe({ triggers: [{ id: "t", kind: "connector", connector: "github", query: { search: "repo:a/b label:x" }, intervalSec: 300 }] }));
    expect(b!.description).toBe("Watches github for items matching: repo:a/b label:x. Checks every 5 minutes.");
  });
  it("a schedule is described from its times", () => {
    const [b] = boxes(pipe({ triggers: [{ id: "t", kind: "schedule", at: ["08:00"], days: ["mon"] }] }));
    expect(b!.description).toContain("Runs at 08:00 on mon");
  });
  it("a step without a description gets its kind's help", () => {
    const [b] = boxes(pipe({ steps: [{ id: "s", name: "Wait", kind: "wait", rules: [] }] as any }));
    expect(b!.description).toContain("Waits a while, or until a time.");
  });
});
