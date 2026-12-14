import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AllProjectsIcon, FoldersIcon, NAV_ICON_VIEWS } from "../src/renderer/icons.js";
import { projectAvatarFace } from "../src/renderer/SideNav.js";
import type { ProjectScope } from "../src/renderer/lib.js";

const STAR = "M12 3.5l2.6 5.3";
const scope = (o: Partial<ProjectScope>): ProjectScope => ({ id: null, name: undefined, projects: [], icons: {}, set: () => {}, ...o }) as ProjectScope;

describe("AllProjectsIcon", () => {
  it("is a decorative 20px outline svg, distinct from the folders", () => {
    const html = renderToStaticMarkup(createElement(AllProjectsIcon, { size: 20 }));
    expect(html).toContain("<svg");
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('stroke="currentColor"');
    expect(html).toContain('width="20"');
    expect(html).toContain('viewBox="0 0 24 24"');
    expect(html).not.toBe(renderToStaticMarkup(createElement(FoldersIcon, { size: 20 })));
  });
  it("leaves the Projects tile on the folders", () => {
    expect(NAV_ICON_VIEWS.projects).toBe(FoldersIcon);
    expect(NAV_ICON_VIEWS.projects).not.toBe(AllProjectsIcon);
  });
});

describe("projectAvatarFace", () => {
  it("shows the star for all projects", () => {
    expect(renderToStaticMarkup(projectAvatarFace(scope({})))).toContain(STAR);
  });
  it("shows initials for a project without an icon", () => {
    const html = renderToStaticMarkup(projectAvatarFace(scope({ id: "a", name: "Acme" })));
    expect(html).not.toContain("<svg");
    expect(html).toContain("A");
  });
  it("shows the uploaded icon", () => {
    const html = renderToStaticMarkup(projectAvatarFace(scope({ id: "a", name: "Acme", icons: { a: "x.png" } })));
    expect(html).toContain('<img class="proj-avatar-img"');
  });
});
