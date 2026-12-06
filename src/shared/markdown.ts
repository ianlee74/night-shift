/**
 * Markdown parsing for the user guide and the Assistant's answers (rendered by
 * src/renderer/Markdown.tsx). Plain data, no React, so it can be tested on its own.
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

/** Inline markdown reduced to its text. */
export function plain(text: string): string {
  return text
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
}

export type Block =
  | { t: "h"; level: number; text: string; id: string }
  | { t: "p"; text: string }
  | { t: "code"; lang: string; text: string }
  | { t: "list"; ordered: boolean; items: { text: string; children: Block[] }[] }
  | { t: "table"; head: string[]; rows: string[][] }
  | { t: "quote"; blocks: Block[] }
  | { t: "hr" };

const LIST_RE = /^(\s*)([-*]|\d+[.)])\s+(.*)$/;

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
    const h = line.match(/^(#{1,6})\s+(.*?)\s*#*$/);
    if (h) {
      out.push({ t: "h", level: h[1]!.length, text: h[2]!, id: uniq(slug(h[2]!)) });
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push({ t: "hr" });
      i++;
      continue;
    }
    if (line.trim().startsWith("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1]!)) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.trim().startsWith("|")) rows.push(cells(lines[i++]!));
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
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,6}\s|\s*```|\s*~~~|>)/.test(lines[i]!) && !LIST_RE.test(lines[i]!) && !(lines[i]!.trim().startsWith("|") && para.length === 0)) para.push(lines[i++]!.trim());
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
      while (k < nested.length && nested[k]!.trim() && !LIST_RE.test(nested[k]!) && !/^\s*```/.test(nested[k]!)) text += (opts.breaks ? "\n" : " ") + nested[k++]!.trim();
      return { text, children: parse(nested.slice(k).join("\n"), opts, used) };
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
