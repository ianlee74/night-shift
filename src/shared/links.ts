/**
 * Finds URLs and file paths in plain text, so a question can show them as links. Pure, so it can
 * be tested like markdown.ts. Only http(s) URLs, `file:///` URLs and paths are found; nothing here
 * opens anything. `opensInApp` says which paths are document types that may open in their app.
 */

export const IMAGE_EXT = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico"];

export type Token =
  | { t: "text"; v: string }
  | { t: "url"; v: string; image: boolean }
  /** `v` is the text as written; `open` is the path to use (no `:line` suffix, no quotes). */
  | { t: "path"; v: string; open: string; image: boolean };

const extOf = (p: string) => {
  const base = p.split(/[\\/]/).pop() ?? "";
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i).toLowerCase() : "";
};

/** Document types that are safe to open with the system's default app. Everything else is only shown in its folder. */
export const OPEN_EXT = [".html", ".htm", ".md", ".markdown", ".txt", ".log", ".pdf", ".json", ".csv", ".tsv", ".xml", ".yaml", ".yml", ".diff", ".patch", ".svg", ...IMAGE_EXT];

/** Whether a path is a document type that may open in its app. Only the final extension counts. */
export function opensInApp(p: string): boolean {
  const base = (p.split(/[\\/]/).pop() ?? "").replace(/[. ]+$/, "");
  // A colon in the last segment is an NTFS alternate stream (or a drive-relative name): never.
  if (base.includes(":")) return false;
  return OPEN_EXT.includes(extOf(base));
}

export function isImagePath(p: string): boolean {
  return IMAGE_EXT.includes(extOf(p));
}

export function isImageUrl(u: string): boolean {
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.hostname === "github.com" && url.pathname.startsWith("/user-attachments/assets/")) return true;
  return IMAGE_EXT.includes(extOf(decodeURIComponent(url.pathname)));
}

/** Drops trailing punctuation and an unmatched closing bracket from a found link. */
function trimEnd(s: string): string {
  for (;;) {
    const c = s[s.length - 1];
    if (c && ".,;:!?".includes(c)) s = s.slice(0, -1);
    else if (c === ")" && count(s, "(") < count(s, ")")) s = s.slice(0, -1);
    else if (c === "]" && count(s, "[") < count(s, "]")) s = s.slice(0, -1);
    else return s;
  }
}
const count = (s: string, ch: string) => s.split(ch).length - 1;

/** `:12` or `:12:3` after a path. */
const LINE_SUFFIX = /:\d+(?::\d+)?$/;
const stripLine = (p: string) => p.replace(LINE_SUFFIX, "");

const WIN_ABS = String.raw`[A-Za-z]:[\\/][^\s"'\`<>|*?]*[^\s"'\`<>|*?.,;:!?)\]]`;
const FILE_URL = String.raw`file:\/\/\/[^\s"'\`<>]*[^\s"'\`<>.,;:!?)\]]`;
const HTTP = String.raw`https?:\/\/[^\s<>"'\`]+`;
const QUOTED = String.raw`\`[^\`\n]+\`|"[^"\n]+"|'[^'\n]+'`;
// A relative path: segments joined by / or \, with at least one separator, ending in .ext or a separator.
const SEG = String.raw`[\w@~+-][\w@~+.-]*`;
const REL = String.raw`(?:\.{1,2}[\\/])?${SEG}(?:[\\/]${SEG})*[\\/]?(?::\d+(?::\d+)?)?`;

const RE = new RegExp(`(${QUOTED})|(${HTTP})|(${FILE_URL})|(${WIN_ABS})|((?<![\\w./\\\\:@-])${REL})`, "g");

/**
 * A path on another computer (`\\server\share`, `//server/share`) or a Windows device path. Only looking at one
 * makes Windows sign in to that server as you, so text from outside never becomes a link to it.
 */
export function isRemotePath(p: string): boolean {
  return /^\s*[\\/]{2}/.test(p);
}

/** Looks like a path on its own (used for a quoted span). */
function looksLikePath(s: string): boolean {
  if (!s || /[\n]/.test(s) || isRemotePath(s)) return false;
  if (/^[A-Za-z]:[\\/]/.test(s) || /^file:\/\/\//.test(s)) return true;
  if (!/[\\/]/.test(s)) return false;
  if (/\s\/\s|^\s|\s$/.test(s)) return false;
  const bare = stripLine(s);
  return /[\\/]$/.test(bare) || /\.[A-Za-z0-9]{1,8}$/.test(bare);
}

function fileUrlToPath(u: string): string {
  try {
    const p = decodeURIComponent(new URL(u).pathname);
    return /^\/[A-Za-z]:/.test(p) ? p.slice(1) : p;
  } catch {
    return u.replace(/^file:\/\/\//, "");
  }
}

/** A relative path that is really a version, a fraction or an abbreviation is not a path. */
function plausibleRelative(s: string): boolean {
  const bare = stripLine(s);
  if (!/[\\/]/.test(bare)) return false;
  if (/[\\/]$/.test(bare)) return true;
  // Otherwise the last segment needs an extension (so "and/or" and "1/2" are not paths).
  const last = bare.split(/[\\/]/).pop() ?? "";
  return /^[^.].*\.[A-Za-z][A-Za-z0-9]{0,7}$|^\.[\w-]+$/.test(last) && !/^\d+(\.\d+)+$/.test(last);
}

export function linkify(text: string): Token[] {
  const out: Token[] = [];
  let last = 0;
  const push = (v: string) => {
    if (!v) return;
    const prev = out[out.length - 1];
    if (prev && prev.t === "text") prev.v += v;
    else out.push({ t: "text", v });
  };
  RE.lastIndex = 0;
  for (let m = RE.exec(text); m; m = RE.exec(text)) {
    const [whole, quoted, http, fileUrl, win, rel] = m;
    let found = whole;
    let start = m.index;
    let tok: Token | null = null;
    if (quoted) {
      const inner = quoted.slice(1, -1);
      if (/^https?:\/\/\S+$/.test(inner)) {
        tok = { t: "url", v: inner, image: isImageUrl(inner) };
      } else if (looksLikePath(inner)) {
        const open = /^file:\/\/\//.test(inner) ? fileUrlToPath(inner) : stripLine(inner);
        if (!isRemotePath(open)) tok = { t: "path", v: inner, open, image: isImagePath(open) };
      }
      if (tok) {
        // Keep the quote marks as plain text around the link.
        push(text.slice(last, start));
        push(quoted[0]!);
        out.push(tok);
        push(quoted[quoted.length - 1]!);
        last = m.index + whole.length;
      } else {
        // Not a link: let the text inside be searched again.
        RE.lastIndex = m.index + 1;
      }
      continue;
    }
    if (http) {
      found = trimEnd(http);
      if (!/^https?:\/\/[^/\s]+/.test(found)) continue;
      tok = { t: "url", v: found, image: isImageUrl(found) };
    } else if (fileUrl) {
      found = trimEnd(fileUrl);
      const open = fileUrlToPath(found);
      tok = { t: "path", v: found, open, image: isImagePath(open) };
    } else if (win) {
      found = win;
      const open = stripLine(found);
      tok = { t: "path", v: found, open, image: isImagePath(open) };
    } else if (rel) {
      found = trimEnd(rel);
      if (!plausibleRelative(found)) continue;
      // "and/or", "w/o" and the like have no extension and no trailing separator.
      const open = stripLine(found);
      tok = { t: "path", v: found, open, image: isImagePath(open) };
    }
    if (!tok || (tok.t === "path" && isRemotePath(tok.open))) continue;
    push(text.slice(last, start));
    out.push(tok);
    last = start + found.length;
    RE.lastIndex = last;
  }
  push(text.slice(last));
  return out;
}
