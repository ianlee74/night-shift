import { describe, expect, it } from "vitest";
import { NAV_ICONS, PAGES, SECTIONS, navGroups, projectInitials, sectionOf } from "../src/shared/nav.js";

describe("navigation", () => {
  it("gives every section its own known icon", () => {
    const icons = SECTIONS.map((s) => s.icon);
    for (const i of icons) expect(NAV_ICONS).toContain(i);
    expect(new Set(icons).size).toBe(icons.length);
  });

  it("opens every page in the section that lists it", () => {
    const want: Record<string, string> = { overview: "home", work: "work", needs: "work", runs: "spend", usage: "spend", pipelines: "pipelines", settings: "settings", help: "help" };
    for (const p of PAGES) expect(sectionOf(p.id).id).toBe(want[p.id]);
  });

  it("puts Settings and Help in the foot", () => {
    const g = navGroups();
    expect(g.foot.map((s) => s.label)).toEqual(["Settings", "Help"]);
    expect(g.main.map((s) => s.label)).toEqual(["Home", "Work", "Pipelines", "Spend"]);
  });

  it("makes project initials from the first two words", () => {
    expect(projectInitials("Night Shift")).toBe("NS");
    expect(projectInitials("website")).toBe("W");
    expect(projectInitials("  home   lab  extra ")).toBe("HL");
    expect(projectInitials("")).toBe("");
  });
});
