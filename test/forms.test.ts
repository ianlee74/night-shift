import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BUILTINS } from "../src/builtin/index.js";
import { TEMPLATES } from "../src/core/templates.js";
import { walkFields, type JsonSchema } from "../src/shared/form.js";

/** Every built-in setting is drawn as a real field with plain help: nobody types JSON or special formats. */

const schemaOf = (f: ((zz: typeof z) => z.ZodType) | undefined) =>
  f ? (z.toJSONSchema(f(z), { io: "input", unrepresentable: "any" }) as JsonSchema) : null;

function problems(schema: JsonSchema | null): string[] {
  const out: string[] = [];
  if (!schema) return out;
  walkFields(schema, (path, s, w) => {
    if (w === "json") out.push(`${path}: drawn as JSON`);
    if (!s.description) out.push(`${path}: no description`);
  });
  return out;
}

const name = (m: (typeof BUILTINS)[number]) => ("type" in m ? m.type : m.name) as string;

describe("settings forms", () => {
  for (const m of BUILTINS) {
    it(`${m.kind} ${name(m)}: every setting is a described field`, () => {
      expect(problems(schemaOf(m.configSchema as never))).toEqual([]);
      if (m.kind === "connector") expect(problems(schemaOf(m.intakeQuery as never))).toEqual([]);
    });
  }

  it("templates ask with labels and help, never comma lists", () => {
    for (const t of TEMPLATES)
      for (const f of t.fields) {
        expect(f.label, `${t.id}.${f.name}`).toBeTruthy();
        expect(f.help ?? "", `${t.id}.${f.name}`).not.toMatch(/comma/i);
        if (f.kind === "choice") expect(Object.keys(f.options ?? {}).length, `${t.id}.${f.name}`).toBeGreaterThan(0);
        if (f.kind === "rows") expect(f.columns?.length, `${t.id}.${f.name}`).toBeGreaterThan(0);
      }
  });
});

describe("pipeline-designer catalog", () => {
  it("is up to date with the code (run `npm run skill:catalog`)", async () => {
    const fs = await import("node:fs");
    const { catalog } = await import("../src/skills/catalog.js");
    const saved = fs.readFileSync(new URL("../skills/night-shift-pipeline/reference/catalog.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    expect(saved === catalog()).toBe(true);
  });
});
