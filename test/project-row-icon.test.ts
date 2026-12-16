import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { projectInitials } from "../src/shared/nav.js";
import { projectGroupIcon } from "../src/renderer/project-avatar.js";

const html = (name: string, icons: Record<string, string> = {}, id = "a") => renderToStaticMarkup(projectGroupIcon({ id, name }, icons));

describe("projectGroupIcon", () => {
  it("shows the uploaded icon", () => {
    const h = html("Acme", { a: "x.png" });
    expect(h).toContain('class="proj-icon"');
    expect(h).toContain('<img class="proj-avatar-img"');
  });
  it("shows initials when the project has no icon", () => {
    const h = html("Acme");
    expect(h).toContain(projectInitials("Acme"));
    expect(h).not.toContain("<img");
    expect(h).not.toContain("<svg");
  });
  it("falls back to the id's initials for a blank name, never the star", () => {
    const h = html("  ", {}, "my-game");
    expect(h).toContain(projectInitials("my-game"));
    expect(h).not.toContain("<svg");
  });
  it("is hidden from screen readers", () => {
    expect(html("Acme")).toContain('aria-hidden="true"');
  });
});
