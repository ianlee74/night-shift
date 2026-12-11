import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { headings } from "../src/shared/markdown.js";

/** Every relative link between the repo's markdown files points at a file, folder or heading that exists. */

const root = path.join(import.meta.dirname, "..");
const IGNORE = new Set(["node_modules", "out", "dist", ".git", "release"]);
// Generated, and huge.
const SKIP_FILES = new Set(["THIRD-PARTY-NOTICES.md"]);

function markdownFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return IGNORE.has(e.name) ? [] : markdownFiles(path.join(dir, e.name));
    return e.name.endsWith(".md") && !SKIP_FILES.has(e.name) ? [path.join(dir, e.name)] : [];
  });
}

/** The text with fenced code blocks and inline code taken out, so example links in them aren't checked. */
function prose(src: string): string {
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of src.replace(/\r\n?/g, "\n").split("\n")) {
    const f = line.match(/^\s*(```+|~~~+)/);
    if (fence) {
      if (f && f[1]!.startsWith(fence)) fence = null;
      continue;
    }
    if (f) {
      fence = f[1]!;
      continue;
    }
    out.push(line.replace(/`[^`]*`/g, ""));
  }
  return out.join("\n");
}

const anchors = new Map<string, Set<string>>();
function anchorsOf(file: string): Set<string> {
  let a = anchors.get(file);
  if (!a) anchors.set(file, (a = new Set(headings(fs.readFileSync(file, "utf8")).map((h) => h.id))));
  return a;
}

describe("links between docs", () => {
  const files = markdownFiles(root);

  it("finds the docs", () => {
    const rel = files.map((f) => path.relative(root, f).replace(/\\/g, "/"));
    expect(rel).toEqual(expect.arrayContaining(["README.md", "CONTRIBUTING.md", "docs/QUICKSTART.md", "docs/ARCHITECTURE.md", "docs/tutorials/first-connector.md"]));
  });

  it("all resolve: files, folders and anchors", () => {
    const broken: string[] = [];
    for (const file of files) {
      const rel = path.relative(root, file).replace(/\\/g, "/");
      for (const m of prose(fs.readFileSync(file, "utf8")).matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
        const target = m[1]!.replace(/^<|>$/g, "");
        if (/^(https?:|mailto:)/i.test(target)) continue;
        const [p, hash] = target.split("#") as [string, string | undefined];
        const dest = p ? path.resolve(path.dirname(file), decodeURIComponent(p)) : file;
        if (!fs.existsSync(dest)) {
          broken.push(`${rel}: ${target} (no such file)`);
          continue;
        }
        if (hash && dest.endsWith(".md") && !anchorsOf(dest).has(hash.toLowerCase())) broken.push(`${rel}: ${target} (no such heading)`);
      }
    }
    expect(broken).toEqual([]);
  });

  it("nothing links to the planning docs that were folded into SPEC.md", () => {
    const stale = files
      .filter((f) => !/[\\/]docs[\\/](PLAN|OPEN-QUESTIONS)\.md$/.test(f))
      .filter((f) => /PLAN\.md|OPEN-QUESTIONS/.test(fs.readFileSync(f, "utf8")))
      .map((f) => path.relative(root, f).replace(/\\/g, "/"));
    expect(stale).toEqual([]);
  });
});
