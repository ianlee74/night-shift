/**
 * Markdown parsing for the user guide and the Assistant's answers (rendered by
 * src/renderer/Markdown.tsx). Plain data, no React, so it can be tested on its own.
 *
 * The subset: headings (`#` to `######`, indented up to 3 spaces), paragraphs, lists (`-`, `*`, `+`,
 * `1.`; nested by indent; `[ ]`/`[x]` task items), fenced code, tables (with or without outer
 * pipes), block quotes and rules (`---`, `***`, `___`, also straight after text). Inline: see
 * `inlineTokens`.
 */

export interface Heading {
  level: number;
  text: string;
  id: string;
}

/** The anchor id of a heading, GitHub style: lower case, punctuation dropped, spaces to dashes. */
export function slug(text: string): string {
  return plain(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}

/** One piece of inline markdown. */
export type Inline =
  | { t: "text"; text: string }
  | { t: "code"; text: string }
  | { t: "strong" | "em" | "del"; children: Inline[] }
  | { t: "link"; href: string; children: Inline[] }
  | { t: "br" };

const ESCAPABLE = "\\`*_~[]()#+-.!|<>";
const alnum = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);

/**
 * Inline markdown as tokens: `code` (also ``double``), **strong**, __strong__, *em*, _em_ (not
 * inside a word, so `needs_you` stays text), ~~del~~, [label](href), <br>, and backslash escapes.
 * An unmatched marker stays literal. The app, the website and `plain()` all build on this.
 */
export function inlineTokens(text: string): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  const flush = () => {
    if (buf) out.push({ t: "text", text: buf });
    buf = "";
  };
  /** The index of a closing `mark` after `from` (underscores must not be followed by a letter or digit). */
  const close = (mark: string, from: number): number => {
    for (let j = text.indexOf(mark, from); j !== -1; j = text.indexOf(mark, j + 1)) {
      if (mark[0] === "_" && alnum(text[j + mark.length])) continue;
      return j;
    }
    return -1;
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === "\\" && i + 1 < text.length && ESCAPABLE.includes(text[i + 1]!)) {
      buf += text[i + 1];
      i += 2;
      continue;
    }
    if (c === "`") {
      let n = 1;
      while (text[i + n] === "`") n++;
      const mark = "`".repeat(n);
      let j = text.indexOf(mark, i + n);
      while (j !== -1 && text[j + n] === "`") {
        let k = j;
        while (text[k] === "`") k++;
        j = text.indexOf(mark, k);
      }
      if (j > i + n) {
        let code = text.slice(i + n, j);
        if (n > 1 && /^ .* $/.test(code) && code.trim()) code = code.slice(1, -1);
        flush();
        out.push({ t: "code", text: code });
        i = j + n;
        continue;
      }
      buf += mark;
      i += n;
      continue;
    }
    if (c === "<") {
      const br = /^<br\s*\/?>/i.exec(text.slice(i, i + 8));
      if (br) {
        flush();
        out.push({ t: "br" });
        i += br[0].length;
        continue;
      }
    }
    if (c === "[") {
      const m = /^\[([^\]]+)\]\(([^)\s]*)\)/.exec(text.slice(i));
      if (m) {
        flush();
        out.push({ t: "link", href: m[2]!, children: inlineTokens(m[1]!) });
        i += m[0].length;
        continue;
      }
    }
    if (c === "*" || c === "_" || c === "~") {
      // Underscores open only outside a word.
      const opens = c !== "_" || !alnum(text[i - 1]);
      if (text[i + 1] === c) {
        const mark = c + c;
        const j = opens ? close(mark, i + 2) : -1;
        if (j > i + 2) {
          flush();
          out.push({ t: c === "~" ? "del" : "strong", children: inlineTokens(text.slice(i + 2, j)) });
          i = j + 2;
          continue;
        }
        buf += mark;
        i += 2;
        continue;
      }
      if (c !== "~" && opens && i + 1 < text.length && !/\s/.test(text[i + 1]!)) {
        let j = close(c, i + 1);
        // `*em*` holds no other `*`; `_em_` ends at a `_` not followed by a letter or digit.
        if (c === "*" && j > i + 1 && text.slice(i + 1, j).includes("*")) j = -1;
        if (j > i + 1) {
          flush();
          out.push({ t: "em", children: inlineTokens(text.slice(i + 1, j)) });
          i = j + 1;
          continue;
        }
      }
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

const tokenText = (ts: Inline[]): string =>
  ts.map((t) => (t.t === "text" || t.t === "code" ? t.text : t.t === "br" ? "\n" : tokenText(t.children))).join("");

/** Inline markdown reduced to its text. */
export function plain(text: string): string {
  return tokenText(inlineTokens(text));
}

/**
 * Cleans up an AI answer that came out malformed before it is shown: a whole answer wrapped in one
 * ```markdown fence is unwrapped, and an answer whose line breaks arrived as literal `\n` characters
 * (and has no real ones) gets real line breaks.
 */
export function tidyAnswer(text: string): string {
  let out = text;
  if (!/[\r\n]/.test(out) && (out.match(/\\n/g) ?? []).length >= 2) out = out.replace(/\\r\\n|\\n/g, "\n").replace(/\\t/g, "\t");
  const m = /^(`{3,})(?:markdown|md)[ \t]*\r?\n([\s\S]*)\r?\n\1$/i.exec(out.trim());
  return m ? m[2]! : out;
}

export type Block =
  | { t: "h"; level: number; text: string; id: string }
  | { t: "p"; text: string }
  | { t: "code"; lang: string; text: string }
  | { t: "list"; ordered: boolean; items: { text: string; children: Block[]; task?: boolean }[] }
  | { t: "table"; head: string[]; rows: string[][] }
  | { t: "quote"; blocks: Block[] }
  | { t: "hr" };

const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const HR_RE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/;
const DELIM_RE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** A table starts at line `i`: a line with a pipe, then a delimiter row (which has a pipe too). */
const tableAt = (lines: string[], i: number): boolean =>
  i + 1 < lines.length && /(?<!\\)\|/.test(lines[i]!) && lines[i + 1]!.includes("|") && DELIM_RE.test(lines[i + 1]!);

/** Whether line `i` ends a paragraph or a list item's own text. */
const interrupts = (lines: string[], i: number): boolean => {
  const l = lines[i]!;
  return HEADING_RE.test(l) || /^\s*(```|~~~)/.test(l) || l.startsWith(">") || HR_RE.test(l) || LIST_RE.test(l) || tableAt(lines, i);
};

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));

/**
 * Parses markdown into blocks. Heading ids are made unique in order (`x`, `x-1`, …). With
 * `breaks`, a single line break inside a paragraph or list item is kept (as the AI writes answers);
 * without it, lines are joined with a space (as the guide is hard-wrapped).
 */
export function parse(src: string, opts: { breaks?: boolean } = {}, used = new Map<string, number>()): Block[] {
  const sep = opts.breaks ? "\n" : " ";
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  let i = 0;
  const uniq = (base: string) => {
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim() || /^<!--.*-->\s*$/.test(line.trim())) {
      i++;
      continue;
    }
    const fence = line.match(/^\s*(```+|~~~+)\s*([\w-]*)/);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(fence[1]!)) body.push(lines[i++]!);
      i++;
      out.push({ t: "code", lang: fence[2] ?? "", text: body.join("\n") });
      continue;
    }
    const h = line.match(HEADING_RE);
    if (h) {
      out.push({ t: "h", level: h[1]!.length, text: h[2]!, id: uniq(slug(h[2]!)) });
      i++;
      continue;
    }
    if (HR_RE.test(line)) {
      out.push({ t: "hr" });
      i++;
      continue;
    }
    if (tableAt(lines, i)) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes("|")) {
        const r = cells(lines[i++]!);
        rows.push(head.map((_, n) => r[n] ?? ""));
      }
      out.push({ t: "table", head, rows });
      continue;
    }
    if (line.startsWith(">")) {
      const body: string[] = [];
      while (i < lines.length && lines[i]!.startsWith(">")) body.push(lines[i++]!.replace(/^>\s?/, ""));
      out.push({ t: "quote", blocks: parse(body.join("\n"), opts, used) });
      continue;
    }
    if (LIST_RE.test(line)) {
      // The whole list, nested items included: list lines, their indented continuations, and
      // blank lines followed by more of the list.
      const body: string[] = [];
      while (i < lines.length) {
        const l = lines[i]!;
        if (LIST_RE.test(l) || (l.trim() && /^\s+/.test(l)) || (!l.trim() && i + 1 < lines.length && (LIST_RE.test(lines[i + 1]!) || /^\s+\S/.test(lines[i + 1]!)))) {
          body.push(l);
          i++;
        } else break;
      }
      out.push(list(body, opts, used));
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && (para.length === 0 || !interrupts(lines, i))) para.push(lines[i++]!.trim());
    if (para.length) out.push({ t: "p", text: para.join(sep) });
    else i++;
  }
  return out;
}

function list(body: string[], opts: { breaks?: boolean }, used: Map<string, number>): Block {
  const first = body[0]!.match(LIST_RE)!;
  const indent = first[1]!.length;
  const ordered = /\d/.test(first[2]!);
  const items: { text: string; rest: string[] }[] = [];
  for (const l of body) {
    const m = l.match(LIST_RE);
    if (m && m[1]!.length <= indent) items.push({ text: m[3]!, rest: [] });
    else if (items.length) items[items.length - 1]!.rest.push(l);
  }
  return {
    t: "list",
    ordered,
    items: items.map((it) => {
      // Continuation text right under the item joins it; anything else is parsed as nested blocks.
      const nested = it.rest.map((l) => l.slice(Math.min(indent + 2, l.length - l.trimStart().length)));
      let k = 0;
      let text = it.text;
      const task = /^\[([ xX])\]\s+/.exec(text);
      if (task) text = text.slice(task[0].length);
      while (k < nested.length && nested[k]!.trim() && !interrupts(nested, k)) text += (opts.breaks ? "\n" : " ") + nested[k++]!.trim();
      return { text, ...(task ? { task: task[1] !== " " } : {}), children: parse(nested.slice(k).join("\n"), opts, used) };
    }),
  };
}

/** The headings of a document, in order, with the ids `Markdown` gives them. */
export function headings(src: string): Heading[] {
  const out: Heading[] = [];
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.t === "h") out.push({ level: b.level, text: plain(b.text), id: b.id });
      else if (b.t === "quote") walk(b.blocks);
    }
  };
  walk(parse(src));
  return out;
}
