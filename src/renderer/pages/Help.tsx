import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import GUIDE from "../../../docs/USER-GUIDE.md?raw";
import { cls, useNav } from "../lib";
import { headings, Markdown, plain, slug } from "../Markdown";
import "./help.css";

/**
 * Help: the user guide (docs/USER-GUIDE.md), the same text the Assistant's AI is given as its
 * reference. Contents down the side, a search that keeps only the sections that mention every
 * word typed, and `params.section` (a heading's anchor) to open at one place.
 */

interface Section {
  id: string;
  title: string;
  text: string;
}

/** The guide split at its `## ` headings; the part before the first is the introduction. */
export function sections(src: string): Section[] {
  const out: Section[] = [];
  for (const chunk of src.split(/^(?=## )/m)) {
    const h = chunk.match(/^## (.*)$/m);
    out.push({ id: h ? slug(h[1]!) : "top", title: h ? plain(h[1]!) : "Introduction", text: chunk });
  }
  return out.filter((s) => s.text.trim());
}

/** One section, parsed and drawn once: typing in the search only shows or hides it. */
const SectionText = memo(function SectionText({ text, hidden, onAnchor }: { text: string; hidden: boolean; onAnchor(id: string): void }) {
  return (
    <div hidden={hidden}>
      <Markdown text={text} onAnchor={onAnchor} />
    </div>
  );
});

export function Help() {
  const nav = useNav();
  const [q, setQ] = useState("");
  // The box keeps up with typing while the sections catch up.
  const search = useDeferredValue(q);
  const body = useRef<HTMLDivElement>(null);
  const all = useMemo(() => sections(GUIDE).map((s) => ({ ...s, lower: s.text.toLowerCase() })), []);
  const toc = useMemo(() => headings(GUIDE).filter((h) => h.level === 2 || h.level === 3), []);
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = words.length ? all.filter((s) => words.every((w) => s.lower.includes(w))) : all;
  const visible = new Set(shown.map((s) => s.id));
  const [current, setCurrent] = useState<string | null>(null);

  const jump = useCallback((id: string) => {
    // In a section the search hides: the search goes, and it's scrolled to once it shows.
    if (!document.getElementById(id)?.offsetParent) setQ("");
    setCurrent(id);
    setTo({ id });
  }, []);
  const [to, setTo] = useState<{ id: string } | null>(null);
  useEffect(() => {
    const el = to && document.getElementById(to.id);
    if (!el || !el.offsetParent) return;
    el.scrollIntoView({ block: "start" });
    setTo(null);
  }, [to, search]);

  useEffect(() => {
    if (nav.params.section) jump(nav.params.section);
    // Only on opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="help-page" data-testid="help">
      <aside className="help-toc" aria-label="Contents">
        <input className="help-search" type="search" placeholder="Search the guide" value={q} onChange={(e) => setQ(e.target.value)} data-testid="help-search" aria-label="Search the guide" />
        <nav>
          {toc
            .filter((h) => !words.length || shown.some((s) => s.id === h.id || s.text.includes(h.text)))
            .map((h) => (
              <a
                key={h.id}
                href={`#${h.id}`}
                className={cls(h.level === 3 ? "toc-sub" : "toc-top", current === h.id && "on")}
                onClick={(e) => {
                  e.preventDefault();
                  jump(h.id);
                }}
              >
                {h.text}
              </a>
            ))}
        </nav>
        <p className="small dim help-ask">
          Ask the Assistant (<span className="kbd">Ctrl K</span>) anything about Night Shift: it reads this guide too.
        </p>
      </aside>
      <div className="help-body" ref={body}>
        {all.map((s) => (
          <SectionText key={s.id} text={s.text} hidden={!visible.has(s.id)} onAnchor={jump} />
        ))}
        {!shown.length && (
          <p className="dim" data-testid="help-none">
            Nothing in the guide mentions “{search}”. Try fewer words, or ask the Assistant.
          </p>
        )}
      </div>
    </div>
  );
}
