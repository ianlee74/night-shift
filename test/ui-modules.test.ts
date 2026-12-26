import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

// By a name TypeScript doesn't follow: the page needs the browser project's types.
const FILE: string = "../src/renderer/pages/settings/Modules.tsx";
const { ModuleState } = (await import(FILE)) as { ModuleState: Parameters<typeof createElement>[0] };
const state = (f: object) => renderToStaticMarkup(createElement(ModuleState as never, { f: { name: "m", hash: "new".repeat(8), trusted: false, loaded: false, provides: [], ...f } } as never));

describe("Settings → Modules, a module's state", () => {
  it("says plainly that a connector or provider needs full access, and isn't loaded yet", () => {
    const html = state({ trusted: true, needsFull: true });
    expect(html).toContain("needs full access");
    expect(html).toContain("runs inside Night Shift, with full access to this PC");
    expect(html).not.toContain("loaded</span>");
  });
  it("says a changed module still runs the version you trusted", () => {
    const html = state({ loaded: true, running: "old".repeat(8) });
    expect(html).toContain("changed");
    expect(html).toContain("Still running the version you trusted");
    expect(html).not.toContain(">loaded<");
  });
  it("shows a loaded one as loaded", () => {
    expect(state({ trusted: true, loaded: true, running: "new".repeat(8) })).toContain(">loaded<");
    expect(state({})).toContain("not trusted");
  });
});
