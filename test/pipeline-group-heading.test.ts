import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const count = (s: string, needle: string) => s.split(needle).length - 1;
const rule = (css: string, selector: string) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = css.match(new RegExp(`(?:^|\\}|\\*/)\\s*${esc}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : null;
};

describe("pipeline group heading", () => {
  const home = readFileSync("src/renderer/pages/home/home.css", "utf8");

  it("defines --group-band in every theme block", () => {
    const css = readFileSync("src/renderer/styles.css", "utf8");
    expect(count(css, "--group-band:")).toBe(count(css, "--raised:"));
    expect(count(css, "--group-band:")).toBe(3);
  });

  it("shades the heading with a larger name and an accent edge", () => {
    const body = rule(home, ".ov-rows .ov-group th");
    expect(body).toBeTruthy();
    expect(body).toContain("var(--group-band)");
    expect(body).not.toContain("var(--raised)");
    expect(body).toContain("inset 3px 0 0 var(--accent)");
    const size = body!.match(/font-size:\s*(\d+)px/);
    expect(Number(size![1])).toBeGreaterThan(14);
  });

  it("enlarges the icon only inside the heading", () => {
    const body = rule(home, ".ov-rows .ov-group .proj-icon");
    expect(body).toBeTruthy();
    expect(body).toMatch(/width:\s*24px/);
    expect(body).toMatch(/height:\s*24px/);
  });

  it("leaves the shared .proj-icon at 16px", () => {
    const css = readFileSync("src/renderer/pages/home/project-note.css", "utf8");
    const body = rule(css, ".proj-icon");
    expect(body).toBeTruthy();
    expect(body).toMatch(/width:\s*16px/);
  });
});
