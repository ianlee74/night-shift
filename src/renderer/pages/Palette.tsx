import { useEffect, useMemo, useRef, useState } from "react";
import { call, cls, PAGES, useNav, type PageId, type Params } from "../lib";

/**
 * The command palette (Ctrl+K): jump to work items, pipelines, workers, connectors, pages and
 * settings tabs, or pause / resume everything.
 */

interface Entry {
  label: string;
  kind: string;
  run(): void;
}

const SETTINGS_TABS = ["connectors", "workers", "providers", "models", "modules", "app"];

export function Palette({ paused, onClose }: { paused: boolean; onClose(): void }) {
  const nav = useNav();
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const [items, setItems] = useState<Entry[]>([]);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    let alive = true;
    const go = (page: PageId, params?: Params) => () => nav.go(page, params);
    const base: Entry[] = [
      { label: paused ? "Resume all work" : "Pause all work", kind: "action", run: () => void window.nightShift.call(paused ? "app.resume" : "app.pause") },
      ...PAGES.map((p) => ({ label: p.label, kind: "page", run: go(p.id) })),
      ...SETTINGS_TABS.map((t) => ({ label: `Settings: ${t[0]!.toUpperCase()}${t.slice(1)}`, kind: "settings", run: go("settings", { tab: t }) })),
    ];
    setItems(base);
    // Everything else loads once, when the palette opens.
    void Promise.allSettled([
      call<{ id: string; name: string }[]>("pipeline.list"),
      call<{ id: string; name: string }[]>("worker.list"),
      call<{ id: string; name: string }[]>("connector.list"),
      call<{ id: number; title: string; stage: string }[]>("work.list", { limit: 300 }),
    ]).then(([p, w, c, wk]) => {
      if (!alive) return;
      const ok = <T,>(r: PromiseSettledResult<T>) => (r.status === "fulfilled" ? r.value : ([] as unknown as T));
      setItems([
        ...base,
        ...ok(p).map((x) => ({ label: x.name, kind: "pipeline", run: go("pipelines", { id: x.id }) })),
        ...ok(w).map((x) => ({ label: x.name, kind: "worker", run: go("settings", { tab: "workers", id: x.id }) })),
        ...ok(c).map((x) => ({ label: x.name, kind: "connector", run: go("settings", { tab: "connectors", id: x.id }) })),
        ...ok(wk).map((x) => ({ label: `#${x.id} ${x.title}`, kind: `work · ${x.stage}`, run: go("work", { id: String(x.id) }) })),
      ]);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((e) => words.every((w) => `${e.label} ${e.kind}`.toLowerCase().includes(w))).slice(0, 50);
  }, [items, q]);
  useEffect(() => setAt(0), [q]);

  const pick = (e: Entry | undefined) => {
    if (!e) return;
    onClose();
    e.run();
  };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <input
          ref={input}
          placeholder="Jump to a work item, pipeline or setting…"
          aria-label="Search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") (e.preventDefault(), setAt((a) => Math.min(shown.length - 1, a + 1)));
            else if (e.key === "ArrowUp") (e.preventDefault(), setAt((a) => Math.max(0, a - 1)));
            else if (e.key === "Enter") pick(shown[at]);
          }}
        />
        <ul role="listbox" data-testid="palette-list">
          {shown.map((e, i) => (
            <li key={`${e.kind}:${e.label}:${i}`} role="option" aria-selected={i === at} className={cls(i === at && "on")} onMouseEnter={() => setAt(i)} onMouseDown={() => pick(e)}>
              <span>{e.label}</span>
              <span className="kind">{e.kind}</span>
            </li>
          ))}
          {!shown.length && <li className="dim">No matches.</li>}
        </ul>
      </div>
    </div>
  );
}
