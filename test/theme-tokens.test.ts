import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const count = (s: string, needle: string) => s.split(needle).length - 1;

describe("theme tokens", () => {
  it("defines --ok-bg in every theme block", () => {
    const css = readFileSync("src/renderer/styles.css", "utf8");
    expect(count(css, "--ok-bg:")).toBe(count(css, "--warn-bg:"));
    expect(count(css, "--ok-bg:")).toBe(3);
  });
  it("styles the running pill green", () => {
    const css = readFileSync("src/renderer/pages/pipeline/graph.css", "utf8");
    const m = css.match(/\.gc-live \.run\s*\{([^}]*)\}/);
    expect(m).toBeTruthy();
    expect(m![1]).toContain("var(--ok)");
    expect(m![1]).toContain("var(--ok-bg)");
  });
});
