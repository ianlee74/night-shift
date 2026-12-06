import { Fragment, type ReactNode } from "react";
import { parse, type Block } from "../shared/markdown";
import "./markdown.css";

export { headings, parse, plain, slug, type Heading } from "../shared/markdown";

/**
 * A small markdown renderer for the user guide and the Assistant's answers. It builds React
 * elements only (never raw HTML), so text from anywhere is safe to show. It knows the subset the
 * guide uses: headings, paragraphs, lists (nested by indent), fenced code, tables, block quotes,
 * rules, and inline code, bold, italics and links. Links to `#anchors` jump within the page; any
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

function render(blocks: Block[], onAnchor?: (id: string) => void): ReactNode[] {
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
      case "code":
        return (
          <pre key={i} className="md-code" data-lang={b.lang || undefined}>
            <code>{b.text}</code>
          </pre>
        );
      case "hr":
        return <hr key={i} />;
      case "quote":
        return <blockquote key={i}>{render(b.blocks, onAnchor)}</blockquote>;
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
                {it.children.length ? <Fragment>{render(it.children, onAnchor)}</Fragment> : null}
              </li>
            ))}
          </L>
        );
      }
    }
  });
}

/** `breaks` keeps single line breaks, for text that isn't hard-wrapped (the AI's answers). */
export function Markdown({ text, onAnchor, className, breaks }: { text: string; onAnchor?: (id: string) => void; className?: string; breaks?: boolean }) {
  return <div className={["md", breaks && "md-breaks", className].filter(Boolean).join(" ")}>{render(parse(text, { breaks }), onAnchor)}</div>;
}
