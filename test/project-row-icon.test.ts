import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { projectInitials } from "../src/shared/nav.js";
import { projectRowIcon } from "../src/renderer/project-avatar.js";

type Scope = Parameters<typeof projectRowIcon>[0];
const scope = (o: Partial<Scope> & { name?: string; noProject?: boolean } = {}): Scope => {
  const name = o.name ?? "Acme";
  return {
    id: null,
    projects: [{ id: "a", name }],
    icons: {},
    of: () => (o.noProject ? null : { id: "a", name }),
    ...o,
  };
};
const html = (s: Scope) => {
  const el = projectRowIcon(s, "p1");
  return el ? renderToStaticMarkup(el) : null;
};

describe("projectRowIcon", () => {
  it("shows the uploaded icon, labelled with the project", () => {
    const h = html(scope({ icons: { a: "x.png" } }))!;
    expect(h).toContain('class="proj-icon"');
    expect(h).toContain('role="img"');
    expect(h).toContain('aria-label="Project: Acme"');
    expect(h).toContain('title="Project: Acme"');
    expect(h).toContain('<img class="proj-avatar-img"');
  });
  it("shows initials when the project has no icon", () => {
    const h = html(scope())!;
    expect(h).toContain(projectInitials("Acme"));
    expect(h).not.toContain("<img");
    expect(h).not.toContain("<svg");
  });
  it("is null when one project is chosen", () => {
    expect(html(scope({ id: "a" }))).toBeNull();
  });
  it("is null when there are no projects", () => {
    expect(html(scope({ projects: [] }))).toBeNull();
  });
  it("is null for a pipeline in no project", () => {
    expect(html(scope({ noProject: true }))).toBeNull();
  });
  it("is null for an unnamed project with no icon (never the star)", () => {
    expect(html(scope({ name: "  " }))).toBeNull();
  });
});
