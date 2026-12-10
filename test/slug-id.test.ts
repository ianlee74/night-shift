import { describe, expect, it } from "vitest";
import { slugId } from "../src/renderer/pages/pipeline/slug.js";

describe("slugId", () => {
  it("joins words with dashes and drops punctuation", () => {
    expect(slugId("Triage bugs")).toBe("triage-bugs");
    expect(slugId("  E2E empty!! ")).toBe("e2e-empty");
    expect(slugId("Ask the bot (Slack & GitHub)")).toBe("ask-the-bot-slack-github");
  });
  it("caps the id at 50 characters", () => {
    const id = slugId("word ".repeat(30));
    expect(id.length).toBeLessThanOrEqual(50);
    expect(id.endsWith("-")).toBe(false);
  });
  it("falls back to pipeline", () => {
    expect(slugId("")).toBe("pipeline");
    expect(slugId("!!!")).toBe("pipeline");
  });
});
