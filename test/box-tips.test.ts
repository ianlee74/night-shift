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
  it("an AI trigger is described from its schedule and prompt, and its sub line says AI trigger", () => {
    const [b] = boxes(pipe({ triggers: [{ id: "t", kind: "ai", everySec: 3600, prompt: "Three blog post ideas about our product" }] }));
    expect(b!.description).toBe('Runs every 1 hour, asking AI for up to 5 items: "Three blog post ideas about our product".');
    expect(b!.sub).toBe("AI trigger · auto");
  });
  it("an AI trigger shows its model and perRun", () => {
    const [b] = boxes(pipe({ triggers: [{ id: "t", kind: "ai", at: ["08:00"], prompt: "x", perRun: 2, model: "anthropic/claude-sonnet-5-5" }] }));
    expect(b!.description).toContain("up to 2 items");
    expect(b!.sub).toBe("AI trigger · anthropic/claude-sonnet-5-5");
  });
  it("shows long intervals in friendly units", () => {
    const [a, b] = boxes(
      pipe({
        triggers: [
          { id: "t", kind: "connector", connector: "github", intervalSec: 86400 },
          { id: "u", kind: "schedule", everySec: 1209600 },
        ],
      }),
    );
    expect(a!.description).toContain("Checks every 1 day.");
    expect(b!.description).toBe("Runs every 2 weeks.");
  });
  it("a monthly schedule is described with its days of the month and months", () => {
    const [a, b] = boxes(
      pipe({
        triggers: [
          { id: "t", kind: "schedule", at: ["09:00"], days: [], monthDays: [1, 15] },
          { id: "u", kind: "schedule", at: ["06:00"], days: [], monthDays: [1], months: ["jan"] },
        ],
      }),
    );
    expect(a!.description).toBe("Runs at 09:00 on day 1, 15.");
    expect(b!.description).toBe("Runs at 06:00 on day 1 in jan.");
  });
  it("a step without a description gets its kind's help", () => {
    const [b] = boxes(pipe({ steps: [{ id: "s", name: "Wait", kind: "wait", rules: [] }] as any }));
    expect(b!.description).toContain("Waits a while, or until a time.");
  });
});
