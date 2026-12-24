import sax from "sax";

/**
 * SVG project icons: telling an SVG from other files, and checking it can be used. Pure.
 *
 * This is NOT a sanitizer. What keeps an SVG icon safe is how it is shown: always through
 * `<img src="data:image/svg+xml;base64,…">`, where browsers run no scripts and load nothing external.
 * Never put the markup in the page (dangerouslySetInnerHTML, <object>, <iframe>, <embed>). Refusing
 * scripts and entities here is a courtesy to whoever opens the icon.svg of an exported project.
 */

const SVG_NS = "http://www.w3.org/2000/svg";
/** How much is parsed at a time, and how deep tags may nest. */
const PIECE = 1024;
const MAX_DEPTH = 500;

/** A tag or attribute name without its prefix. */
const local = (name: string) => name.slice(name.lastIndexOf(":") + 1);

/**
 * Whether a file is meant to be an SVG: its first tag is `svg`. A broken SVG passes, so that it gets an
 * SVG error. Runs before the size check, so it is one linear scan.
 */
export function looksLikeSvg(bytes: Uint8Array): boolean {
  // Latin-1 without NULs reads the tags of UTF-8 and UTF-16 files alike.
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    .toString("latin1")
    .replace(/^(?:\xef\xbb\xbf|\xff\xfe|\xfe\xff)/, "")
    .replaceAll("\0", "");
  let at = text.indexOf("<");
  if (at < 0 || /\S/.test(text.slice(0, at))) return false;
  while (at >= 0) {
    if (text.startsWith("<!--", at)) {
      const end = text.indexOf("-->", at + 4);
      if (end < 0) return false;
      at = text.indexOf("<", end + 3);
    } else if (text[at + 1] === "?" || text[at + 1] === "!") at = text.indexOf("<", at + 2);
    else return local(/^[^\s/>]*/.exec(text.slice(at + 1, at + 101))![0]) === "svg";
  }
  return false;
}

const ENCODING = "The SVG isn't saved as UTF-8. Save it as UTF-8 and try again.";
const NAMESPACE = `The SVG has no \`xmlns="${SVG_NS}"\` on its svg tag, so it can't be shown. Export it again as a standalone SVG file.`;
const ENTITIES = "The SVG declares its own entities, which icons can't use. Export it again as plain SVG.";
const SCRIPT = "The SVG contains a script, which icons can't use. Export it again without scripts.";
const damaged = (line: number) => `The SVG is damaged: it isn't valid XML (line ${line}). Export it again and try again.`;

/** The text of a UTF-8 SVG, or null when it is in, or says it is in, another encoding. */
function decode(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  // UTF-16 without a byte order mark is valid UTF-8, full of NULs.
  if (text.includes("\0")) return null;
  const start = text.trimStart();
  const declaration = start.startsWith("<?xml") ? start.slice(0, Math.max(0, start.indexOf("?>"))) : "";
  const encoding = /\sencoding\s*=\s*["']([^"']*)["']/.exec(declaration)?.[1]?.toLowerCase();
  if (encoding === undefined || encoding === "utf-8" || encoding === "us-ascii") return text;
  // Older Illustrator files say iso-8859-1 and are plain ASCII, which reads the same either way.
  return /^(?:iso-8859-|windows-125)/.test(encoding) && bytes.every((b) => b < 0x80) ? text : null;
}

/** What is wrong with an SVG as an icon, as a message for the owner; null when it can be used. */
export function checkSvg(bytes: Uint8Array): string | null {
  const text = decode(bytes);
  if (text === null) return ENCODING;

  let depth = 0;
  let roots = 0;
  let rootOk = false;
  let ownEntities = false;
  let usesOwnEntities = false;
  let script = false;
  // The types leave out strictEntities: only XML's five entities are known, not HTML's.
  const parser = sax.parser(true, { xmlns: true, strictEntities: true } as sax.SAXOptions);
  parser.onerror = (err) => {
    // sax doesn't expand a file's own entities, so using one is an error to it. Go on: the file is
    // refused for declaring them, which says more than "damaged".
    if (ownEntities && err.message.startsWith("Invalid character entity")) {
      usesOwnEntities = true;
      (parser as { error: Error | null }).error = null;
      return;
    }
    throw err;
  };
  parser.ondoctype = (doctype) => {
    if (doctype.replace(/"[^"]*"|'[^']*'/g, "").includes("[")) ownEntities = true;
  };
  parser.onattribute = (attr) => {
    if (attr.name.startsWith("xmlns:")) return;
    const name = local(attr.name).toLowerCase();
    if (name.startsWith("on")) script = true;
    if (name === "href" && /^javascript:/i.test(attr.value.replace(/[\s\x00-\x1f\x7f-\x9f]/g, ""))) script = true;
  };
  parser.onopentag = (tag) => {
    if (depth++ === 0) {
      if (++roots > 1) throw new Error("A second root element");
      rootOk = local(tag.name) === "svg" && (tag as sax.QualifiedTag).uri === SVG_NS;
    }
    if (local(tag.name).toLowerCase() === "script") script = true;
  };
  parser.onclosetag = () => void depth--;
  try {
    const inner = parser as unknown as { bufferCheckPosition: number; sgmlDecl: string; tags: unknown[] };
    // sax limits its buffers to 64 KB between writes, and an embedded image can be longer.
    inner.bufferCheckPosition = Infinity;
    // In pieces, to stop at the two things sax takes quadratic time over, which no real icon has: a long
    // `<!…` that isn't a comment, CDATA or doctype, and very deep nesting.
    for (let i = 0; i < text.length; i += PIECE) {
      parser.write(text.slice(i, i + PIECE));
      if (inner.sgmlDecl.length > PIECE || inner.tags.length > MAX_DEPTH) return damaged(parser.line + 1);
    }
    parser.close();
  } catch {
    return damaged(parser.line + 1);
  }
  if (roots !== 1) return damaged(parser.line + 1);
  // The root's namespace may be one of the file's own entities, so that comes first.
  if (usesOwnEntities) return ENTITIES;
  if (!rootOk) return NAMESPACE;
  if (ownEntities) return ENTITIES;
  return script ? SCRIPT : null;
}
