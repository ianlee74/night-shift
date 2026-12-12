import fs from "node:fs";
import path from "node:path";
import { parse, plain, type Block } from "../../src/shared/markdown.js";
import { esc, type Page } from "./html.js";
import { inline, renderBlocks } from "./markdown-html.js";

/** The user guide as website pages: one per `##` chapter, split from the one parsed document. */

export interface Chapter {
  id: string;
  title: string;
  blocks: Block[];
  /** The `###` headings, for "On this page". */
  sections: { id: string; text: string }[];
}

export interface Guide {
  title: string;
  intro: Block[];
  chapters: Chapter[];
  /** Every heading id → the chapter's id (the intro's headings: "index"). */
  where: Map<string, string>;
}

const BANNER = "This is the Night Shift user guide, the same one the app shows under Help.";

export function splitGuide(src: string): Guide {
  const blocks = parse(src);
  const first = blocks[0];
  const title = first && first.t === "h" && first.level === 1 ? plain(first.text) : "Night Shift user guide";
  const intro: Block[] = [];
  const chapters: Chapter[] = [];
  const where = new Map<string, string>();
  let cur: Chapter | undefined;
  for (const b of blocks) {
    if (b.t === "h" && b.level === 1 && b === first) continue;
    if (b.t === "h" && b.level === 2) {
      cur = { id: b.id, title: plain(b.text), blocks: [], sections: [] };
      chapters.push(cur);
    }
    if (b.t === "h") where.set(b.id, cur ? cur.id : "index");
    if (!cur) intro.push(b);
    else {
      cur.blocks.push(b);
      if (b.t === "h" && b.level === 3) cur.sections.push({ id: b.id, text: plain(b.text) });
    }
  }
  return { title, intro, chapters, where };
}

/** Maps a guide link to a site link, or throws naming it. `from` is the page it is on (`index` or a chapter id). */
export function linkRewriter(g: Guide, from: string): (href: string) => string {
  return (href) => {
    if (/^(https?:|mailto:)/.test(href)) return href;
    if (href.startsWith("#")) {
      const target = g.where.get(href.slice(1));
      if (!target) throw new Error(`docs/USER-GUIDE.md links to ${href}, which isn't a heading`);
      return target === from ? href : `${target}.html${href}`;
    }
    throw new Error(`docs/USER-GUIDE.md has the link "${href}", which the website doesn't know how to rewrite. Handle it in scripts/site/guide.ts (for a repo file, link its GitHub URL).`);
  };
}

const lower = (blocks: Block[]): Block[] => blocks.map((b) => (b.t === "h" ? { ...b, level: Math.max(b.level - 1, 1) } : b));

const nav = (g: Guide, here: string) =>
  `<nav class="chapters" aria-label="Guide chapters"><ol>${g.chapters.map((c) => `<li><a href="${c.id}.html"${c.id === here ? ' aria-current="page"' : ""}>${esc(c.title)}</a></li>`).join("")}</ol></nav>`;

const search = () =>
  `<div class="gsearch" data-index="search.json"><label for="gq">Search the guide</label><input id="gq" type="search" autocomplete="off" placeholder="Search the guide"><ul id="gres" aria-live="polite"></ul></div>`;

function words(blocks: Block[]): string {
  const out: string[] = [];
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.t === "p") out.push(plain(b.text));
      else if (b.t === "list") b.items.forEach((i) => (out.push(plain(i.text)), walk(i.children)));
      else if (b.t === "quote") walk(b.blocks);
    }
  };
  walk(blocks);
  return out.join(" ");
}

export interface SearchEntry {
  text: string;
  page: string;
  id: string;
  excerpt: string;
}

/** The search index: every `##` and `###` heading with the start of its section. */
export function searchIndex(g: Guide): SearchEntry[] {
  const out: SearchEntry[] = [];
  const all = [{ id: "index", blocks: g.intro }, ...g.chapters.map((c) => ({ id: c.id, blocks: c.blocks }))];
  for (const part of all) {
    for (let i = 0; i < part.blocks.length; i++) {
      const b = part.blocks[i]!;
      if (b.t !== "h" || b.level < 2 || b.level > 3) continue;
      let j = i + 1;
      while (j < part.blocks.length && !(part.blocks[j]!.t === "h" && (part.blocks[j] as any).level <= b.level)) j++;
      out.push({ text: plain(b.text), page: part.id, id: b.id, excerpt: words(part.blocks.slice(i + 1, j)).slice(0, 200) });
    }
  }
  return out;
}

export function guidePages(src: string): { pages: Page[]; search: SearchEntry[]; guide: Guide } {
  const g = splitGuide(src);
  const pages: Page[] = [];
  const banner = `<p class="banner">${BANNER}</p>`;
  const introOpts = { link: linkRewriter(g, "index") };
  pages.push({
    file: "guide/index.html",
    nav: "guide",
    title: `${g.title} | Night Shift`,
    description: "How Night Shift works and how to set it up, from a one-step folder watcher to branching pipelines with approvals.",
    main: `<div class="wrap docs"><aside class="side">${nav(g, "")}</aside><article class="doc">${banner}<h1>${esc(g.title)}</h1>${renderBlocks(g.intro, introOpts)}${search()}<h2 id="all-chapters">Chapters</h2>${nav(g, "")}</article></div>`,
  });
  g.chapters.forEach((c, i) => {
    const prev = g.chapters[i - 1];
    const next = g.chapters[i + 1];
    const file = `guide/${c.id}.html`;
    const opts = { link: linkRewriter(g, c.id) };
    const onThis = c.sections.length ? `<nav class="onthis" aria-label="On this page"><h2>On this page</h2><ul>${c.sections.map((s) => `<li><a href="#${esc(s.id)}">${esc(s.text)}</a></li>`).join("")}</ul></nav>` : "";
    pages.push({
      file,
      nav: "guide",
      title: `${c.title} | Night Shift guide`,
      description: words(c.blocks).slice(0, 155) || `${c.title}, a chapter of the Night Shift user guide.`,
      main: `<div class="wrap docs"><aside class="side"><details class="chmenu" open><summary>Chapters</summary>${nav(g, c.id)}</details></aside><article class="doc">${banner}${renderBlocks(lower(c.blocks), opts)}${onThis}<nav class="pn" aria-label="Previous and next">${prev ? `<a rel="prev" href="${prev.id}.html">← ${esc(prev.title)}</a>` : `<a href="index.html">← Guide contents</a>`}${next ? `<a rel="next" href="${next.id}.html">${esc(next.title)} →</a>` : ""}</nav></article></div>`,
    });
  });
  return { pages, search: searchIndex(g), guide: g };
}

export const readGuide = (root: string): string => fs.readFileSync(path.join(root, "docs", "USER-GUIDE.md"), "utf8");
export { inline };
