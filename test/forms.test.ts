import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BUILTINS } from "../src/builtin/index.js";
import { walkFields, type JsonSchema } from "../src/shared/form.js";
import type { ToolDef } from "../src/sdk/index.js";
import { slackTools } from "../src/connectors/slack.js";
import { discordTools } from "../src/connectors/discord.js";
import { emailTools } from "../src/connectors/email.js";
import { webhookTools } from "../src/connectors/webhook.js";
import { folderTools } from "../src/connectors/folder.js";
import { freshdeskTools } from "../src/connectors/freshdesk.js";
import { webSearchTools } from "../src/connectors/web-search.js";
import { githubTools } from "../src/connectors/github.js";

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
});

/** Every tool of every built-in connector: has an input, and each of its fields is described and drawn as a real field. */
describe("tool inputs", () => {
  const lists: [string, ToolDef[]][] = [
    ["slack", slackTools()],
    ["discord", discordTools()],
    ["email", emailTools()],
    ["webhook", webhookTools()],
    ["folder", folderTools()],
    ["freshdesk", freshdeskTools()],
    ["web-search", webSearchTools("Any domain.")],
    ["github", githubTools()],
  ];
  for (const m of BUILTINS) {
    const toolList = (m as { toolList?: () => ToolDef[] }).toolList;
    if (m.kind === "connector" && toolList && !lists.some(([n]) => n === name(m))) lists.push([name(m), toolList()]);
  }
  for (const [conn, tools] of lists)
    for (const t of tools)
      it(`${conn} ${t.name}: every field is described`, () => {
        expect(t.input, "has an input").toBeTypeOf("function");
        const schema = z.toJSONSchema(t.input!(z), { io: "input", unrepresentable: "any" }) as JsonSchema;
        expect(problems(schema)).toEqual([]);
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
