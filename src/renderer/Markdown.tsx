import { Fragment, useState, type ReactNode } from "react";
import { copy } from "./lib";
import { parse, type Block } from "../shared/markdown";
import "./markdown.css";

export { headings, parse, plain, slug, type Heading } from "../shared/markdown";

/**
 * A small markdown renderer for the user guide and the Assistant's answers. It builds React
 * elements only (never raw HTML), so text from anywhere is safe to show. It knows the subset the
 * guide uses: headings, paragraphs, lists (nested by indent), fenced code, tables, block quotes,
 * rules, and inline code, bold, italics and links. A fenced code block has a copy button (the
 * usual copy icon) that shows on hover (or keyboard focus) and copies the whole block. Links to `#anchors` jump within the page; any
 * other link is shown as its text and address, not followed.
 */

/** Inline markdown: `code`, **bold**, *italics* and [links](#anchor). */
export function inline(text: string, onAnchor?: (id: string) => void): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /`([^`]+)`|\*\*(.+?)\*\*|\*([^*\s][^*]*?)\*|\[([^\]]+)\]\(([^)\s]*)\)/g;
  let last = 0;
  let k = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(<code key={k++}>{m[1]}</code>);
    else if (m[2] !== undefined) out.push(<strong key={k++}>{inline(m[2], onAnchor)}</strong>);
    else if (m[3] !== undefined) out.push(<em key={k++}>{inline(m[3], onAnchor)}</em>);
    else {
      const label = m[4]!;
      const href = m[5]!;
      if (href.startsWith("#") && onAnchor) {
        const id = href.slice(1);
        out.push(
          <a
            key={k++}
            href={href}
            onClick={(e) => {
              e.preventDefault();
              onAnchor(id);
            }}
          >
            {inline(label, onAnchor)}
          </a>,
        );
      } else out.push(<span key={k++} title={href}>{inline(label, onAnchor)}</span>);
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Draws fenced blocks of a given language its own way; a renderer that returns null leaves the block as code. */
export type BlockRenderers = Record<string, (text: string) => ReactNode>;

function render(blocks: Block[], onAnchor?: (id: string) => void, custom?: BlockRenderers): ReactNode[] {
  return blocks.map((b, i) => {
    switch (b.t) {
      case "h": {
        const H = `h${Math.min(6, b.level + 1)}` as "h2";
        return (
          <H key={i} id={b.id} data-heading={b.level}>
            {inline(b.text, onAnchor)}
          </H>
        );
      }
      case "p":
        return <p key={i}>{inline(b.text, onAnchor)}</p>;
      case "code": {
        const own = custom && b.lang && Object.prototype.hasOwnProperty.call(custom, b.lang) ? custom[b.lang]!(b.text) : null;
        return own ? <Fragment key={i}>{own}</Fragment> : <CodeBlock key={i} lang={b.lang} text={b.text} />;
      }
      case "hr":
        return <hr key={i} />;
      case "quote":
        return <blockquote key={i}>{render(b.blocks, onAnchor, custom)}</blockquote>;
      case "table":
        return (
          <div key={i} className="md-table">
            <table>
              <thead>
                <tr>
                  {b.head.map((c, j) => (
                    <th key={j}>{inline(c, onAnchor)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((r, j) => (
                  <tr key={j}>
                    {r.map((c, n) => (
                      <td key={n}>{inline(c, onAnchor)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "list": {
        const L = b.ordered ? "ol" : "ul";
        return (
          <L key={i}>
            {b.items.map((it, j) => (
              <li key={j}>
                {inline(it.text, onAnchor)}
                {it.children.length ? <Fragment>{render(it.children, onAnchor, custom)}</Fragment> : null}
              </li>
            ))}
          </L>
        );
      }
    }
  });
}

/** The usual copy icon (two overlapping sheets), and a tick for once it's copied. */
const COPY_ICON = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
);
const CHECK_ICON = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

/** A fenced code block, with a copy button that shows when the pointer is over it. */
export function CodeBlock({ lang, text }: { lang: string; text: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <div className="md-code-wrap">
      <pre className="md-code" data-lang={lang || undefined}>
        <code>{text}</code>
      </pre>
      <button
        type="button"
        className={["md-copy", copied && "done", copied === false && "failed"].filter(Boolean).join(" ")}
        data-testid="md-copy"
        aria-label={copied === null ? "Copy code" : copied ? "Copied" : "Couldn't copy"}
        title={copied === null ? "Copy code" : copied ? "Copied" : "Couldn't copy"}
        onClick={() =>
          void copy(text).then((ok) => {
            setCopied(ok);
            setTimeout(() => setCopied(null), 1500);
          })
        }
      >
        {copied ? CHECK_ICON : COPY_ICON}
      </button>
    </div>
  );
}

/** `breaks` keeps single line breaks, for text that isn't hard-wrapped (the AI's answers). */
export function Markdown({ text, onAnchor, className, breaks, blocks }: { text: string; onAnchor?: (id: string) => void; className?: string; breaks?: boolean; blocks?: BlockRenderers }) {
  return <div className={["md", breaks && "md-breaks", className].filter(Boolean).join(" ")}>{render(parse(text, { breaks }), onAnchor, blocks)}</div>;
}
