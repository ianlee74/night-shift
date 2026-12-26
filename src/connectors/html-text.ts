/**
 * HTML as plain text, for pages, search results and work items other people wrote. It goes through
 * the text once, so a page made to be slow to read (thousands of unclosed tags) can't hold up the app.
 */

/** Tags whose content isn't text to read. */
const SKIP = new Set(["script", "style", "noscript", "svg", "template"]);
/** Tags that end a line. */
const BREAK = new Set(["p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6"]);
const ENTITY: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'" };
/** How much is read when the caller gives no limit. */
const MAX = 5 * 1024 * 1024;

/** Plain text as HTML: shown as it is, with its line breaks. */
export const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r?\n/g, "<br>");

export interface HtmlTextOptions {
  /** What a list item starts with, e.g. "- ". */
  bullet?: string;
  /** What stands for a tag inside a line: a space for web pages, nothing where the markup is an editor's. */
  gap?: string;
  /** Characters of HTML read; the rest is left out. */
  max?: number;
}

export function htmlToText(html: string, o: HtmlTextOptions = {}): string {
  const s = html.slice(0, o.max ?? MAX);
  const lower = s.toLowerCase();
  const gap = o.gap ?? " ";
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt < 0) {
      out.push(entities(s.slice(i)));
      break;
    }
    out.push(entities(s.slice(i, lt)));
    // A < that starts no tag is text, e.g. "a < b".
    if (!/[a-z!/?]/.test(lower[lt + 1] ?? "")) {
      out.push("<");
      i = lt + 1;
      continue;
    }
    if (s.startsWith("<!--", lt)) {
      const end = s.indexOf("-->", lt + 4);
      out.push(gap);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    const gt = s.indexOf(">", lt);
    if (gt < 0) break;
    const closing = lower[lt + 1] === "/";
    const name = /^[a-z][a-z0-9]*/.exec(lower.slice(lt + (closing ? 2 : 1), Math.min(gt, lt + 20)))?.[0] ?? "";
    i = gt + 1;
    if (!closing && SKIP.has(name) && s[gt - 1] !== "/") {
      const end = lower.indexOf(`</${name}`, i);
      const shut = end < 0 ? -1 : s.indexOf(">", end);
      out.push(gap);
      if (shut < 0) break;
      i = shut + 1;
    } else if (name === "br" || (closing && BREAK.has(name))) out.push("\n");
    else if (!closing && name === "li" && o.bullet) out.push(o.bullet);
    else out.push(gap);
  }
  return out.join("");
}

function entities(s: string): string {
  return s.includes("&") ? s.replace(/&(nbsp|amp|lt|gt|quot|apos|#39);/gi, (_m, e: string) => ENTITY[e.toLowerCase()]!) : s;
}

/** Lines without spaces around them or several between words, and no empty ones. */
export function tidyLines(text: string): string {
  return text
    .split("\n")
    .map((l) => l.replace(/[ \t\r\f\v\u00a0]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}
