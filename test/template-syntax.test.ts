import { describe, expect, it } from "vitest";
import { fillTemplate, fillValue, singleBraceRefs, templateRefs, upgradeTemplate, upgradeValue } from "../src/core/rules.js";

const fields: Record<string, unknown> = { title: "Fix {it}", n: 3, data: { repo: "a/b" }, list: [1, 2] };
const get = (p: string[]) => p.reduce<unknown>((c, k) => (c == null || typeof c !== "object" ? undefined : (c as Record<string, unknown>)[k]), fields);

/** How templates filled before `{{field}}`: `{field}`, with `{{` and `}}` for literal braces. */
function oldFill(text: string): string {
  return text.replace(/\{\{|\}\}|\{([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)\}/g, (m, name: string | undefined) => {
    if (m === "{{") return "{";
    if (m === "}}") return "}";
    const v = get(name!.split("."));
    return v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  });
}

describe("{{field}} templates", () => {
  it("fills {{field}}, with spaces inside, dotted paths and missing fields", () => {
    expect(fillTemplate("Title: {{title}} / {{ data.repo }} / [{{nope}}]", get)).toBe("Title: Fix {it} / a/b / []");
  });
  it("leaves single braces, code and JSON alone", () => {
    const text = 'if (x) {return} {"a": 1} {title}';
    expect(fillTemplate(text, get)).toBe(text);
    expect(templateRefs(text)).toEqual([]);
  });
  it("writes a literal {{ as \\{{, and a backslash before a field as \\\\{{", () => {
    expect(fillTemplate("\\{{title}} is {{title}}", get)).toBe("{{title}} is Fix {it}");
    expect(fillTemplate("done\\\\{{n}}.md and C:\\x", get)).toBe("done\\3.md and C:\\x");
  });
  it("keeps a whole-field value's type in an input", () => {
    expect(fillValue({ n: "{{n}}", l: "{{ list }}", s: "#{{n}}" }, get)).toEqual({ n: 3, l: [1, 2], s: "#3" });
  });
  it("finds old single-brace placeholders for a warning", () => {
    expect(singleBraceRefs("{title} {{body}} \\{x} {a.b}")).toEqual(["title", "a"]);
  });
});

describe("upgradeTemplate", () => {
  const cases = [
    "Fix {title} in {data.repo}",
    "Reply as JSON: {{\"ok\": true}}",
    "{{{title}}}",
    "{{{{title}}}}",
    "{{title}} is literal",
    "{ not a field } and {123}",
    "{title}{n}",
    "out\\{title}.md",
    "C:\\docs\\{title}",
    "\\{{x}}",
    "",
  ];
  it.each(cases)("fills %j the same as before", (text) => {
    expect(fillTemplate(upgradeTemplate(text), get)).toBe(oldFill(text));
  });
  it("writes the new form", () => {
    expect(upgradeTemplate("Fix {title}: {{x}}")).toBe("Fix {{title}}: {x}");
    expect(upgradeValue({ a: ["{n}"], b: 2 })).toEqual({ a: ["{{n}}"], b: 2 });
  });
});

describe("moving saved pipelines and files to {{field}}", () => {
  const old = {
    id: "p",
    name: "P",
    triggers: [{ id: "s", kind: "schedule", everySec: 60, key: "{number}", title: "Stale: {title}", input: { q: "{x}" } }],
    steps: [
      { id: "a", name: "A", kind: "build", mode: "text", prompt: "Fix {title}. Reply {{\"ok\": true}}" },
      { id: "b", name: "B", kind: "ask", question: "Ship {title}?", checklist: ["Read {url}"], until: "{when}", outputs: ["y"] },
      { id: "c", name: "C", kind: "build", mode: "agent", prompt: "go", workspace: { type: "git", connector: "gh", branch: "sdlc/issue-{data.number}" } },
      { id: "d", name: "D", kind: "action", connector: "x", tool: "t", input: { n: "{n}", list: ["{a}", 2] } },
    ],
    edges: [],
  };
  const want = {
    ...old,
    triggers: [{ ...old.triggers[0], key: "{{number}}", title: "Stale: {{title}}", input: { q: "{{x}}" } }],
    steps: [
      { ...old.steps[0], prompt: 'Fix {{title}}. Reply {"ok": true}' },
      { ...old.steps[1], question: "Ship {{title}}?", checklist: ["Read {{url}}"], until: "{{when}}" },
      { ...old.steps[2], workspace: { type: "git", connector: "gh", branch: "sdlc/issue-{{data.number}}" } },
      { ...old.steps[3], input: { n: "{{n}}", list: ["{{a}}", 2] } },
    ],
  };

  it("upgrades a nightShift: 2 file and reads a 3 as it is", async () => {
    const { upgradeFile } = await import("../src/core/template-upgrade.js");
    expect(upgradeFile({ nightShift: 2, pipelines: [old], presets: [{ id: "s", name: "S", step: old.steps[0] }] })).toEqual({
      nightShift: 3,
      pipelines: [want],
      presets: [{ id: "s", name: "S", step: want.steps[0] }],
    });
    expect(upgradeFile({ nightShift: 3, pipelines: [old] })).toEqual({ nightShift: 3, pipelines: [old] });
    expect(upgradeFile({ nightShift: 1 })).toBeNull();
  });

  it("migrates a database: pipelines, presets, versions and the owner's notice", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const { MIGRATIONS, migrate } = await import("../src/core/store.js");
    const { migrateTemplates } = await import("../src/core/template-upgrade.js");
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    for (const m of MIGRATIONS.slice(0, MIGRATIONS.indexOf(migrateTemplates))) db.exec(m as string);
    db.prepare("INSERT INTO meta (key, value) VALUES ('schema', ?)").run(String(MIGRATIONS.indexOf(migrateTemplates)));
    db.prepare("INSERT INTO config (kind, id, data, updated_at) VALUES ('pipeline', 'p', ?, 'x')").run(JSON.stringify(old));
    db.prepare("INSERT INTO config (kind, id, data, updated_at) VALUES ('preset', 's', ?, 'x')").run(JSON.stringify({ id: "s", name: "S", step: old.steps[0] }));
    db.prepare("INSERT INTO graph_versions (pipeline, version, hash, data, at) VALUES ('p', 1, 'h', ?, 0)").run(JSON.stringify(old));
    db.prepare("INSERT INTO graph_versions (pipeline, version, hash, data, at) VALUES ('p', 2, 'h', '{}', 0)").run();
    db.prepare("INSERT INTO settings (key, value) VALUES ('owner', ?)").run(JSON.stringify({ name: "I", notify: { connector: "c", tool: "t", input: { text: "{question} on {title}" } } }));
    expect(migrate(db)).toBe(MIGRATIONS.length);
    const data = (sql: string) => JSON.parse((db.prepare(sql).get() as { data: string }).data);
    expect(data("SELECT data FROM config WHERE kind = 'pipeline'")).toEqual(want);
    expect(data("SELECT data FROM config WHERE kind = 'preset'").step).toEqual(want.steps[0]);
    expect(data("SELECT data FROM graph_versions WHERE version = 1")).toEqual(want);
    expect((db.prepare("SELECT hash FROM graph_versions WHERE version = 1").get() as { hash: string }).hash).not.toBe("h");
    expect(JSON.parse((db.prepare("SELECT value FROM settings WHERE key = 'owner'").get() as { value: string }).value).notify.input).toEqual({ text: "{{question}} on {{title}}" });
  });

  it("reads a module written for single braces the old way", async () => {
    const { moduleTemplate } = await import("../src/core/template-upgrade.js");
    expect(moduleTemplate("{ref}#comment-{id}")).toBe("{{ref}}#comment-{{id}}");
    expect(moduleTemplate("{{ref}}#comment-{{id}}")).toBe("{{ref}}#comment-{{id}}");
    expect(moduleTemplate({ channel: "{channel}", ts: "{ts}" })).toEqual({ channel: "{{channel}}", ts: "{{ts}}" });
  });
});
