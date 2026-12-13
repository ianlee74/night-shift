import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { it, expect } from "vitest";
import { parse, headings } from "../src/shared/markdown.js";
it("base", () => {
  const g = readFileSync("docs/USER-GUIDE.md", "utf8");
  const now = JSON.stringify([parse(g), headings(g), parse(g, { breaks: true })]);
  mkdirSync("node_modules/.tmp-base", { recursive: true });
  const f = "node_modules/.tmp-base/b.json";
  if (!existsSync(f)) writeFileSync(f, now);
  else expect(now).toBe(readFileSync(f, "utf8"));
});
