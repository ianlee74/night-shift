import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { projectInitials } from "../src/shared/nav.js";
import { pipelineProjectLabel } from "../src/renderer/project-avatar.js";

const projects = [
  { id: "a", name: "Acme" },
  { id: "my-game", name: "  " },
];
const html = (id: string | undefined, list = projects, icons: Record<string, string> = {}) => renderToStaticMarkup(pipelineProjectLabel(id, list, icons));

describe("pipelineProjectLabel", () => {
  it("shows a known project's icon, name and title", () => {
    const h = html("a", projects, { a: "x.png" });
    expect(h).toContain('data-testid="canvas-project"');
    expect(h).toContain('title="Project: Acme"');
    expect(h).toContain('<img class="proj-avatar-img" src="x.png"');
    expect(h).toContain('<span class="pc-project-name">Acme</span>');
    expect(h).not.toContain("dim");
  });
  it("shows initials when the project has no icon", () => {
    const h = html("a");
    expect(h).toContain(`aria-hidden="true">${projectInitials("Acme")}</span>`);
    expect(h).not.toContain("<img");
  });
  it("falls back to the id for a blank name", () => {
    const h = html("my-game");
    expect(h).toContain('title="Project: my-game"');
    expect(h).toContain('<span class="pc-project-name">my-game</span>');
  });
  it("says No project, without an icon, whether or not the projects are known", () => {
    for (const id of [undefined, ""])
      for (const list of [projects, []]) {
        const h = html(id, list);
        expect(h).toContain('class="pc-project dim"');
        expect(h).toContain('data-testid="canvas-project"');
        expect(h).toContain("No project");
        expect(h).toContain("This pipeline isn&#x27;t in a project");
        expect(h).not.toContain("proj-icon");
      }
  });
  it("shows the id of a project that isn't there", () => {
    const h = html("gone");
    expect(h).toContain('class="pc-project dim"');
    expect(h).toContain('title="Project not found: gone"');
    expect(h).toContain('<span class="pc-project-name">gone</span>');
    expect(h).not.toContain("No project");
    expect(h).not.toContain("proj-icon");
  });
  it("shows nothing while the projects aren't known", () => {
    expect(pipelineProjectLabel("a", [], {})).toBeNull();
  });
});

describe("wiring", () => {
  it("the canvas's top bar shows the draft's project between the name and the state", () => {
    const src = readFileSync("src/renderer/pages/Pipelines.tsx", "utf8");
    expect(src).toMatch(/<h2>\{p\.name\}<\/h2>\s*\{pipelineProjectLabel\(p\.project, [^}]*\)\}\s*<span[^\n]*data-testid="canvas-state"/);
  });
});
