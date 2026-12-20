import { inlineTokens, type Block, type Inline } from "../../src/shared/markdown.js";
import type { LabelPills } from "../../src/shared/sample-diagrams.js";
import { esc } from "./html.js";

/**
 * Renders the blocks of src/shared/markdown.ts to escaped HTML. The same subset as the app (headings,
 * paragraphs, lists, code, tables, quotes, rules; inline code, bold, italics, links). Unlike the app,
 * links are followed: `link` maps a link target to its final href (and may throw).
 */
export interface RenderOpts {
  link: (href: string) => string;
  /** Names shown as colored labels where a table has them as code. */
  pills?: LabelPills;
}

export function inline(text: string, o: RenderOpts, pills?: LabelPills): string {
  const html = (ts: Inline[]): string =>
    ts
      .map((t) => {
        switch (t.t) {
          case "text":
            return esc(t.text);
          case "code": {
            const p = pills?.get(t.text);
            if (p) return `<span class="label-pill" style="background:${esc(p.background)};color:${esc(p.color)}">${esc(t.text)}</span>`;
            return `<code>${esc(t.text)}</code>`;
          }
          case "strong":
            return `<strong>${html(t.children)}</strong>`;
          case "em":
            return `<em>${html(t.children)}</em>`;
          case "del":
            return `<del>${html(t.children)}</del>`;
          case "br":
            return "<br/>";
          case "link":
            return `<a href="${esc(o.link(t.href))}">${html(t.children)}</a>`;
        }
      })
      .join("");
  return html(inlineTokens(text));
}

export function renderBlocks(blocks: Block[], o: RenderOpts): string {
  return blocks
    .map((b): string => {
      switch (b.t) {
        case "h": {
          const level = Math.min(Math.max(b.level, 1), 6);
          return `<h${level} id="${esc(b.id)}">${inline(b.text, o)}</h${level}>`;
        }
        case "p":
          return `<p>${inline(b.text, o)}</p>`;
        case "code":
          return `<pre tabindex="0"><code>${esc(b.text)}</code></pre>`;
        case "list": {
          const tag = b.ordered ? "ol" : "ul";
          return `<${tag}>${b.items.map((i) => `<li${i.task === undefined ? "" : ' class="task"'}>${i.task === undefined ? "" : `<input type="checkbox" disabled${i.task ? " checked" : ""}> `}${inline(i.text, o)}${renderBlocks(i.children, o)}</li>`).join("")}</${tag}>`;
        }
        case "table":
          return `<div class="scroll" tabindex="0"><table><thead><tr>${b.head.map((c) => `<th scope="col">${inline(c, o)}</th>`).join("")}</tr></thead><tbody>${b.rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c, o, o.pills)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
        case "quote":
          return `<blockquote>${renderBlocks(b.blocks, o)}</blockquote>`;
        case "hr":
          return "<hr>";
      }
    })
    .join("\n");
}
