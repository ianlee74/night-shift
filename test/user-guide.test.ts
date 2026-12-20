import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { BUILTINS } from "../src/builtin/index.js";
import { TASK_KINDS } from "../src/core/ai.js";
import { SAMPLES } from "../src/core/samples.js";
import { BUILT_IN_SKILLS, referenceFor } from "../src/host/assistant.js";
import { catalogParts } from "../src/host/designer.js";
import { COMMANDS, WORK_STAGES } from "../src/renderer/assistant/slash.js";
import { SECTIONS, SETTINGS_TABS } from "../src/shared/nav.js";
import { headings, parse } from "../src/shared/markdown.js";
import { STAGE_LABELS } from "../src/shared/ui.js";

/**
 * The user guide (docs/USER-GUIDE.md) is what Help shows and what the Assistant's AI is given as
 * its reference, so it must keep up with the app. These checks fail when something the app offers
 * isn't in the guide: a module, an example, a slash command, a section, a stage, a task kind.
 * When one fails, document the new thing in the guide (see CLAUDE.md), don't loosen the test.
 */

const GUIDE = fs.readFileSync(new URL("../docs/USER-GUIDE.md", import.meta.url), "utf8");
const has = (s: string) => GUIDE.includes(s);

describe("the user guide covers the app", () => {
  it("names every built-in connector type and provider", () => {
    const missing = BUILTINS.map((m) => (m.kind === "function" ? m.name : m.type)).filter((n) => !has(`\`${n}\``));
    expect(missing).toEqual([]);
  });

  it("names every sample pipeline", () => {
    expect(SAMPLES.map((t) => t.id).filter((id) => !has(`\`${id}\``))).toEqual([]);
    expect(SAMPLES.map((t) => t.title).filter((title) => !has(title))).toEqual([]);
  });

  it("lists every slash command and built-in skill", () => {
    const names = [...COMMANDS.map((c) => c.name), ...BUILT_IN_SKILLS];
    expect(names.filter((n) => !has(`\`/${n}`))).toEqual([]);
  });

  it("describes every side-menu section and view", () => {
    const labels = SECTIONS.flatMap((s) => [s.label, ...s.views.map((v) => v.label)]);
    expect(labels.filter((l) => !has(l))).toEqual([]);
  });

  it("explains every stage, by its id and its label", () => {
    expect(WORK_STAGES.filter((s) => !has(`\`${s}\``))).toEqual([]);
    expect(Object.values(STAGE_LABELS).filter((l) => !has(l as string))).toEqual([]);
  });

  it("names every model task kind", () => {
    expect(TASK_KINDS.filter((k) => !has(`\`${k}\``))).toEqual([]);
  });

  it("names every Settings tab", () => {
    expect(SETTINGS_TABS.map((t) => t.label).filter((t) => !has(`**${t}**`))).toEqual([]);
  });

  it("has no links to headings that don't exist", () => {
    const ids = new Set(headings(GUIDE).map((h) => h.id));
    const links = [...GUIDE.matchAll(/\]\(#([^)]+)\)/g)].map((m) => m[1]!);
    expect(links.filter((l) => !ids.has(l))).toEqual([]);
  });
});

describe("the guide renderer", () => {
  it("parses headings, lists, tables and code", () => {
    const b = parse("# T\n\nText **b** `c`.\n\n- one\n  - nested\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```yaml\nx: 1\n```\n");
    expect(b.map((x) => x.t)).toEqual(["h", "p", "list", "table", "code"]);
    const list = b[2] as { items: { text: string; children: { t: string }[] }[] };
    expect(list.items.map((i) => i.text)).toEqual(["one", "two"]);
    expect(list.items[0]!.children[0]!.t).toBe("list");
  });

  it("gives repeated headings unique ids", () => {
    expect(headings("## A\n\n## A\n").map((h) => h.id)).toEqual(["a", "a-1"]);
  });
});

describe("the Assistant's reference", () => {
  it("always carries the guide", () => {
    const r = referenceFor("what does the pause button do?");
    expect(r.text).toContain("<guide>");
    expect(r.text).toContain("# Night Shift user guide");
    expect(r.text).not.toContain("<catalog>");
    expect(r.parts).toEqual(["the user guide"]);
  });

  it("adds the catalog, and the sections of named modules, for pipeline questions", () => {
    const r = referenceFor("How do I set up a pipeline from Slack with a script?");
    expect(r.text).toContain("<catalog>");
    expect(r.text).toContain("### `script`");
    expect(r.text).toContain("### `slack`");
    expect(r.text).not.toContain("### `github`");
    expect(r.parts).toEqual(["the user guide", "catalog: slack", "catalog: script"]);
  });

  it("goes by the owner's words only, not the AI's answers", () => {
    const r = referenceFor("and then?", [
      { who: "you", text: "what does Pause all do?" },
      { who: "ai", text: "It stops new work in every pipeline, including the github and folder connectors' intakes." },
    ]);
    expect(r.text).not.toContain("<catalog>");
  });

  it("caps the catalog sections it carries", () => {
    // Name every section, twice over (so the total passes the cap however small the catalog gets).
    const names = [...catalogParts().parts.keys()];
    const r = referenceFor("a pipeline using " + [...names, ...names].join(", "));
    expect(r.text.length - referenceFor("hi").text.length).toBeLessThan(47_000); // 29,000 of sections, plus the file shape and the index of what's left
    // Each named section is either carried or listed as left out for length.
    const left = /left out for length: ([^.]+)\./.exec(r.text)?.[1]?.split(", ") ?? [];
    for (const n of names) expect(r.parts.includes(`catalog: ${n}`) || left.includes(n)).toBe(true);
  });
});
