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

// ── contrast (WCAG): 4.5:1 for text, 3:1 for the edge of a control and a bar in a chart ──

/** The colours a theme block sets. */
function tokens(css: string, start: string): Record<string, string> {
  const at = css.indexOf(start);
  expect(at).toBeGreaterThan(-1);
  return Object.fromEntries([...css.slice(at, css.indexOf("}", at)).matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1]!, m[2]!]));
}
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe("theme contrast", () => {
  const css = readFileSync("src/renderer/styles.css", "utf8").replaceAll("\r\n", "\n");
  const themes = { dark: tokens(css, ":root {"), light: tokens(css, ':root[data-theme="light"] {'), system: tokens(css, ':root[data-theme="system"] {') };

  it("has the same light colours for Light and for Follow Windows", () => expect(themes.system).toEqual(themes.light));

  for (const [name, t] of Object.entries(themes)) {
    const low = (pairs: [string, string, number][]) => pairs.filter(([a, b, min]) => contrast(t[a]!, t[b]!) < min).map(([a, b]) => `${a} on ${b}: ${contrast(t[a]!, t[b]!).toFixed(2)}`);
    it(`${name}: text can be read on every background`, () => {
      const text = ["--text", "--soft", "--dim", "--accent", "--bad", "--warn-text", "--ok"];
      const on = ["--bg", "--panel", "--raised", "--side", "--group-band"];
      expect(low([...text.flatMap((a) => on.map((b): [string, string, number] => [a, b, 4.5])), ["--on-accent", "--accent", 4.5], ["--bad", "--bad-bg", 4.5], ["--warn-text", "--warn-bg", 4.5], ["--ok", "--ok-bg", 4.5]])).toEqual([]);
    });
    it(`${name}: controls and chart bars stand out`, () => {
      const series = ["1", "2", "3", "4", "5", "6", "other"].map((n): [string, string, number] => [`--series-${n}`, "--panel", 3]);
      expect(low([...["--bg", "--panel", "--raised"].map((b): [string, string, number] => ["--control", b, 3]), ...series])).toEqual([]);
    });
  }

  it("draws buttons and fields with the control edge, and a picked answer in the theme's own colours", () => {
    expect(css).toMatch(/\nbutton \{[^}]*border: 1px solid var\(--control\)/);
    expect(css).toMatch(/\nselect,\ntextarea \{[^}]*border: 1px solid var\(--control\)/);
    expect(readFileSync("src/renderer/pages/work/work.css", "utf8")).toMatch(/\.wk-opt\.on \{[^}]*color: var\(--on-accent\)/);
  });
  it("stops the pulse for people who asked for less motion", () => {
    expect(readFileSync("src/renderer/pages/work/work.css", "utf8")).toMatch(/prefers-reduced-motion: reduce\)[^@]*\.wk-dot\.run \{ animation: none/);
  });
});
