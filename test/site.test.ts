import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildSite } from "../scripts/site/build.js";
import { guidePages, linkRewriter, splitGuide } from "../scripts/site/guide.js";
import { esc } from "../scripts/site/html.js";
import { renderBlocks } from "../scripts/site/markdown-html.js";
import { fromApi, LATEST_URL, NO_RELEASE, type Release } from "../scripts/site/release.js";
import { boxesOf, pipelineDiagram } from "../scripts/site/diagram.js";
import { pipelineDiagramBefore } from "./fixtures/site-diagram-before.js";
import { grouped } from "../scripts/site/samples.js";
import { W, heightOf } from "../src/renderer/pages/pipeline/geometry.js";
import { SAMPLE_GROUPS, SAMPLES } from "../src/core/samples.js";
import { headings, parse } from "../src/shared/markdown.js";
import { SAMPLE_DIAGRAMS } from "../src/shared/sample-diagrams.js";
import { SAMPLE_TEAMS } from "../src/shared/samples.js";

const root = path.join(import.meta.dirname, "..");
const GUIDE = fs.readFileSync(path.join(root, "docs", "USER-GUIDE.md"), "utf8");
const FAKE: Release = { tag: "v9.9.9", version: "9.9.9", file: "Night-Shift-Setup-9.9.9.exe", url: "https://github.com/ianlee74/night-shift/releases/download/v9.9.9/Night-Shift-Setup-9.9.9.exe", notes: "https://github.com/ianlee74/night-shift/releases/tag/v9.9.9", date: "2026-01-01" };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ns-site-"));
const withRelease = path.join(tmp, "a");
const without = path.join(tmp, "b");
beforeAll(async () => {
  await buildSite({ out: withRelease, release: FAKE });
  await buildSite({ out: without, release: NO_RELEASE });
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const htmlFiles = (dir: string) => walk(dir).filter((f) => f.endsWith(".html"));
const read = (dir: string, file: string) => fs.readFileSync(path.join(dir, file), "utf8");
const ids = (html: string) => new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!));

describe("every page", () => {
  it("has the head tags and one h1", () => {
    for (const f of htmlFiles(withRelease)) {
      const html = fs.readFileSync(f, "utf8");
      const name = path.relative(withRelease, f);
      expect(html, name).toContain('<html lang="en">');
      expect(html, name).toMatch(/<title>[^<]+<\/title>/);
      for (const m of ['name="description"', 'rel="canonical" href="https://', 'property="og:title"', 'property="og:description"', 'property="og:image" content="https://', 'name="twitter:card" content="summary_large_image"']) expect(html, `${name} ${m}`).toContain(m);
      expect((html.match(/<h1[ >]/g) ?? []).length, `${name} h1`).toBe(1);
    }
  });

  it("links only to files and anchors that exist, with no link starting with /", () => {
    for (const f of htmlFiles(withRelease)) {
      const html = fs.readFileSync(f, "utf8");
      const name = path.relative(withRelease, f);
      for (const m of html.matchAll(/\b(?:href|src)="([^"]*)"/g)) {
        const ref = m[1]!.replace(/&amp;/g, "&");
        if (/^(https?:|mailto:)/.test(ref)) continue;
        expect(ref.startsWith("/"), `${name}: ${ref}`).toBe(false);
        const [file, hash] = ref.split("#");
        const target = file ? path.join(path.dirname(f), file.split("?")[0]!) : f;
        expect(fs.existsSync(target), `${name}: ${ref}`).toBe(true);
        if (hash && target.endsWith(".html")) expect(ids(fs.readFileSync(target, "utf8")).has(hash), `${name}: ${ref}`).toBe(true);
      }
    }
  });

  it("is in the sitemap, except 404", () => {
    const sitemap = read(withRelease, "sitemap.xml");
    const pages = htmlFiles(withRelease).map((f) => path.relative(withRelease, f).replace(/\\/g, "/")).filter((f) => f !== "404.html");
    for (const p of pages) expect(sitemap).toContain(`<loc>https://ianlee74.github.io/night-shift/${p === "index.html" ? "" : p}</loc>`);
    expect(sitemap).not.toContain("404");
    expect([...sitemap.matchAll(/<loc>/g)].length).toBe(pages.length);
    expect(read(withRelease, "robots.txt")).toContain("Sitemap: https://ianlee74.github.io/night-shift/sitemap.xml");
    expect(fs.existsSync(path.join(withRelease, ".nojekyll"))).toBe(true);
  });
});

describe("guide", () => {
  it("has one page per chapter and each heading id exactly once", () => {
    const chapters = GUIDE.split("\n").filter((l) => /^## /.test(l)).length;
    const pages = htmlFiles(path.join(withRelease, "guide")).filter((f) => !f.endsWith("index.html"));
    expect(pages.length).toBe(chapters);
    const all = htmlFiles(path.join(withRelease, "guide")).map((f) => fs.readFileSync(f, "utf8")).join("\n");
    for (const h of headings(GUIDE)) {
      if (h.level === 1) continue;
      expect([...all.matchAll(new RegExp(`\\bid="${h.id}"`, "g"))].length, h.id).toBe(1);
    }
  });

  it("has the banner, search data and rewrites links to the chapter holding the heading", () => {
    const g = splitGuide(GUIDE);
    expect(read(withRelease, "guide/index.html")).toContain("the same one the app shows under Help");
    const index = JSON.parse(read(withRelease, "guide/search.json"));
    expect(index.length).toBeGreaterThan(20);
    expect(index[0]).toHaveProperty("excerpt");
    const some = [...g.where.entries()].find(([, c]) => c !== "index")!;
    expect(linkRewriter(g, "elsewhere")(`#${some[0]}`)).toBe(`${some[1]}.html#${some[0]}`);
    expect(linkRewriter(g, some[1])(`#${some[0]}`)).toBe(`#${some[0]}`);
  });

  it("fails the build on a link it doesn't know", () => {
    expect(() => guidePages(`# T\n\n## A\n\nSee [the file](docs/SPEC.md).\n`)).toThrow(/docs\/SPEC\.md/);
    expect(() => guidePages(`# T\n\n## A\n\nSee [nowhere](#nope).\n`)).toThrow(/#nope/);
    expect(guidePages(`# T\n\n## A\n\nSee [x](https://example.com) and [y](#a).\n`).pages.length).toBe(2);
  });
});

describe("markdown-html", () => {
  it("escapes headings, code and text", () => {
    const html = renderBlocks(parse("## <script>alert(1)</script> & co\n\n```\n<script>x && y</script>\n```\n\nA <b>tag</b> & `<i>`.\n"), { link: (h) => h });
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; co");
    expect(html).toContain("x &amp;&amp; y");
    expect(esc(`"a" & 'b'`)).toBe("&quot;a&quot; &amp; &#39;b&#39;");
  });
});

describe("samples", () => {
  it("has a card, a page and a .yaml for each, grouped by team", () => {
    const gallery = read(withRelease, "samples/index.html");
    for (const s of SAMPLES) {
      expect(gallery).toContain(`href="${s.id}.html"`);
      expect(fs.existsSync(path.join(withRelease, "samples", `${s.id}.html`))).toBe(true);
      expect(read(withRelease, `samples/${s.id}.yaml`)).toBe(s.yaml);
      expect(read(withRelease, `samples/${s.id}.html`)).toContain("Start from a sample");
    }
    for (const g of SAMPLE_GROUPS) {
      expect(gallery).toContain(`href="${g.id}.html"`);
      const page = read(withRelease, `samples/${g.id}.html`);
      for (const id of g.members) {
        expect(page).toContain(`href="${id}.html"`);
        expect(read(withRelease, `samples/${id}.html`)).toContain(`href="${g.id}.html"`);
      }
      if (g.docs) expect(page).toContain('class="sdocs"');
    }
    expect(read(withRelease, "samples/sdlc.html")).toContain('<svg class="sd"');
    // Its labels table shows each label in the drawing's color.
    for (const [name, p] of SAMPLE_DIAGRAMS.sdlc!.labels!(SAMPLES.filter((s) => s.group === "sdlc").map((s) => s.doc)))
      expect(read(withRelease, "samples/sdlc.html"), name).toContain(`<td><span class="label-pill" style="background:${p.background};color:${p.color}">${name}</span></td>`);
    const order = grouped().map((g) => g.key);
    expect(order.filter((k) => k !== "advanced")).toEqual(SAMPLE_TEAMS.filter((t) => order.includes(t)));
    if (order.includes("advanced")) expect(order.at(-1)).toBe("advanced");
  });
});

describe("sample diagrams", () => {
  const pl = (s: (typeof SAMPLES)[number]) => s.doc.pipelines[0] as { triggers?: any[]; steps?: any[]; subpipelines?: any[]; edges?: { from: string; to: string }[] };

  it("draws one labelled diagram per page, with the file in an expander", () => {
    for (const s of SAMPLES) {
      const html = read(withRelease, `samples/${s.id}.html`);
      const p = pl(s);
      const nodes = [...(p.triggers ?? []), ...(p.steps ?? []), ...(p.subpipelines ?? [])];
      const ids = new Set(nodes.map((n) => String(n.id)));
      // The header logo is an <svg> on every page too; count only the diagram.
      expect((html.match(/<svg class="diagram-svg"/g) ?? []).length, s.id).toBe(1);
      const start = html.indexOf('<svg class="diagram-svg"');
      const svg = html.slice(start, html.indexOf("</svg>", start));
      expect(svg.length, s.id).toBeGreaterThan(0);
      expect(svg).toContain('role="img"');
      expect(svg).toContain("<title");
      expect(svg).toContain("<desc");
      expect((svg.match(/class="d-box/g) ?? []).length, s.id).toBe(nodes.length);
      expect((svg.match(/<path class="d-wire/g) ?? []).length, s.id).toBe((p.edges ?? []).filter((e) => ids.has(e.from) && ids.has(e.to)).length);
      for (const n of nodes) expect(svg, `${s.id} ${n.id}`).toContain(esc(String(n.name ?? n.id)).slice(0, 20));
      expect(html).toContain('<details class="more-info yaml">');
      expect(html.indexOf("<pre")).toBeGreaterThan(html.indexOf('<details class="more-info yaml">'));
      expect(html).not.toContain("<h2>The file</h2>");
      expect(html).toContain(`href="${s.id}.yaml" download`);
    }
  });

  it("draws every sample exactly as before it was built on the shared diagram model", () => {
    // The model before it had no sub-pipelines, so samples with one (the SDLC set) have nothing to compare with.
    for (const s of SAMPLES.filter((x) => !pl(x).subpipelines?.length)) expect(pipelineDiagram(s), s.id).toBe(pipelineDiagramBefore(s));
  });

  it("leaves no two boxes overlapping", () => {
    for (const s of SAMPLES) {
      const boxes = boxesOf(s);
      for (const [i, a] of boxes.entries())
        for (const b of boxes.slice(i + 1)) {
          const apart = a.x + W <= b.x || b.x + W <= a.x || a.y + heightOf(a.outs.length) <= b.y || b.y + heightOf(b.outs.length) <= a.y;
          expect(apart, `${s.id}: ${a.id} and ${b.id}`).toBe(true);
        }
    }
  });

  const tiny = (steps: any[], edges: any[]) =>
    ({ id: "t", title: "T", doc: { pipelines: [{ triggers: [{ id: "in", name: "In <b>", connector: "folder" }], steps, edges }] } }) as any;

  it("escapes names, skips edges to missing nodes, defaults x/y, shows error only when wired", () => {
    const step = { id: "a", name: "A & B", kind: "build" };
    const svg = pipelineDiagram(tiny([step], [{ from: "in", to: "a" }, { from: "a", to: "ghost" }]));
    expect(svg).toContain("A &amp; B");
    expect(svg).toContain("In &lt;b&gt;");
    expect(svg).not.toContain("<b>");
    expect((svg.match(/<path class="d-wire/g) ?? []).length).toBe(1);
    expect(boxesOf(tiny([step], [])).find((b) => b.id === "a")).toMatchObject({ x: 240, y: 0 });
    expect(svg).not.toContain(">error<");
    expect(pipelineDiagram(tiny([step, { id: "b", kind: "wait" }], [{ from: "a", to: "b", output: "error" }]))).toContain(">error<");
  });
});

describe("release and Home", () => {
  it("links the release's installer, or releases/latest", () => {
    expect(read(withRelease, "index.html")).toContain(`href="${FAKE.url}"`);
    expect(read(withRelease, "index.html")).toContain(FAKE.file);
    const fallback = read(without, "index.html");
    expect(fallback).toContain(`href="${LATEST_URL}"`);
    expect(fallback).not.toContain("Night-Shift-Setup-");
    expect(fromApi({ tag_name: "v1.2.3", html_url: "n", assets: [{ name: "x.blockmap", browser_download_url: "b" }, { name: "Night-Shift-Setup-1.2.3.exe", browser_download_url: "https://e/x.exe" }] }).url).toBe("https://e/x.exe");
    expect(fromApi({ tag_name: "v1.2.3", assets: [] })).toEqual(NO_RELEASE);
    expect(fromApi(null)).toEqual(NO_RELEASE);
  });

  it("states what it is and what it costs, and invents nothing", () => {
    const home = read(withRelease, "index.html");
    for (const t of ["single-user Windows app", "Free", "your own AI provider", "Your team&#39;s work queue, handled overnight"]) expect(home).toContain(t);
    expect(home).not.toMatch(/testimonial|trusted by|stars on|users worldwide/i);
    expect(home).toContain('"operatingSystem":"Windows"');
    expect(home).toContain('"price":"0"');
    expect(home).not.toContain("winget install");
    for (const c of ["Folder", "Email", "Slack", "Freshdesk", "GitHub", "Azure DevOps", "MCP servers", "Web"]) expect(home).toContain(c);
  });
});
