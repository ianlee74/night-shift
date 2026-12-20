import { Fragment, useState, type ReactNode } from "react";
import { copy } from "./lib";
import { inlineTokens, parse, type Block, type Inline } from "../shared/markdown";
import type { LabelPills } from "../shared/sample-diagrams";
import "./markdown.css";

export { headings, parse, plain, slug, type Heading } from "../shared/markdown";

/**
 * A small markdown renderer for the user guide and the Assistant's answers. It builds React
 * elements only (never raw HTML), so text from anywhere is safe to show. It knows the subset the
 * guide uses: headings, paragraphs, lists (nested by indent, with task items), fenced code, tables,
 * block quotes, rules, and inline code, bold, italics, strikethrough, `<br>` and links (see
 * src/shared/markdown.ts for the exact subset). A fenced code block has a copy button (the
 * usual copy icon) that shows on hover (or keyboard focus) and copies the whole block. Links to `#anchors` jump within the page; any
 * other link is shown as its text and address, not followed.
 */

/** Inline markdown: `code`, **bold**, *italics* and [links](#anchor). */
export function inline(text: string, onAnchor?: (id: string) => void, pills?: LabelPills): ReactNode[] {
  const nodes = (ts: Inline[]): ReactNode[] =>
    ts.map((t, k) => {
      switch (t.t) {
        case "text":
          return t.text;
        case "code":
          return pills?.has(t.text) ? (
            <span key={k} className="md-pill" style={pills.get(t.text)}>
              {t.text}
            </span>
          ) : (
            <code key={k}>{t.text}</code>
          );
        case "strong":
          return <strong key={k}>{nodes(t.children)}</strong>;
        case "em":
          return <em key={k}>{nodes(t.children)}</em>;
        case "del":
          return <del key={k}>{nodes(t.children)}</del>;
        case "br":
          return <br key={k} />;
        case "link": {
          if (t.href.startsWith("#") && onAnchor) {
            const id = t.href.slice(1);
            return (
              <a
                key={k}
                href={t.href}
                onClick={(e) => {
                  e.preventDefault();
                  onAnchor(id);
                }}
              >
                {nodes(t.children)}
              </a>
            );
          }
          return (
            <span key={k} title={t.href}>
              {nodes(t.children)}
            </span>
          );
        }
      }
    });
  return nodes(inlineTokens(text));
}

/** Draws fenced blocks of a given language its own way; a renderer that returns null leaves the block as code. */
export type BlockRenderers = Record<string, (text: string) => ReactNode>;

function render(blocks: Block[], onAnchor?: (id: string) => void, custom?: BlockRenderers, pills?: LabelPills): ReactNode[] {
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
        return <blockquote key={i}>{render(b.blocks, onAnchor, custom, pills)}</blockquote>;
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
                      <td key={n}>{inline(c, onAnchor, pills)}</td>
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
              <li key={j} className={it.task !== undefined ? "md-task" : undefined}>
                {it.task !== undefined ? <input type="checkbox" disabled checked={it.task} readOnly aria-label={it.task ? "Done" : "Not done"} /> : null}
                {inline(it.text, onAnchor)}
                {it.children.length ? <Fragment>{render(it.children, onAnchor, custom, pills)}</Fragment> : null}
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

/** `breaks` keeps single line breaks, for text that isn't hard-wrapped (the AI's answers). `pills` shows those names, written as code in a table, as colored labels. */
export function Markdown({ text, onAnchor, className, breaks, blocks, pills }: { text: string; onAnchor?: (id: string) => void; className?: string; breaks?: boolean; blocks?: BlockRenderers; pills?: LabelPills }) {
  return <div className={["md", breaks && "md-breaks", className].filter(Boolean).join(" ")}>{render(parse(text, { breaks }), onAnchor, blocks, pills)}</div>;
}
