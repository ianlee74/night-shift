import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CONFIG_KINDS } from "../src/core/config.js";

/**
 * Every command the renderer and the assistant name as a plain string exists in the app's command
 * table. Renderer calls are untyped strings, so a renamed or removed command would only fail at
 * run time; this keeps them in step.
 */

const root = path.resolve(__dirname, "..");
const files = (dir: string, ext: RegExp): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name), ext) : ext.test(d.name) ? [path.join(dir, d.name)] : []));

function commandNames(): Set<string> {
  const names = new Set<string>();
  for (const f of files(path.join(root, "src/host"), /\.ts$/)) {
    for (const m of fs.readFileSync(f, "utf8").matchAll(/^\s+"([a-z][a-z0-9-]*\.[a-z0-9.-]+)": \{/gm)) names.add(m[1]!);
  }
  for (const k of Object.keys(CONFIG_KINDS)) for (const op of ["list", "show", "put", "remove"]) names.add(`${k}.${op}`);
  return names;
}

describe("commands named in the UI", () => {
  it("all exist", () => {
    const known = commandNames();
    expect(known.has("pipeline.overview")).toBe(true);
    const missing: string[] = [];
    for (const f of [...files(path.join(root, "src/renderer"), /\.tsx?$/)]) {
      const text = fs.readFileSync(f, "utf8");
      for (const m of text.matchAll(/\b(?:call|useCall|nightShift\.call)(?:<[^()]*?>)?\(\s*"([a-z][a-z0-9-]*\.[a-z0-9.-]+)"/g)) {
        if (!known.has(m[1]!)) missing.push(`${path.relative(root, f)}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
