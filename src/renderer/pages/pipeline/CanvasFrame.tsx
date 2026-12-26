import { useEffect, useState } from "react";
import { Menu, Modal } from "../../components";
import { INSPECTOR, inspectorWidth } from "./canvas-view";
import { diffPipelines } from "./upgrade-diff";
import type { Pipeline } from "./types";

/** The parts round the canvas: the More menu, the edge that resizes the inspector, and what to do when somebody else saved. */

export function MoreMenu({ items }: { items: { label: string; title?: string; danger?: boolean; testId: string; onPick(): void }[] }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="pc-menu">
      <button aria-haspopup="menu" aria-expanded={open} title="Setup, versions, the pipeline as a file, and Delete" onClick={() => setOpen(!open)} data-testid="canvas-more">
        More <span aria-hidden>▾</span>
      </button>
      {open && (
        <Menu label="More" className="pc-menu-list" onClose={() => setOpen(false)}>
          {items.map((x) => (
            <button key={x.testId} role="menuitem" className={x.danger ? "danger" : undefined} title={x.title} onClick={() => (setOpen(false), x.onPick())} data-testid={x.testId}>
              {x.label}
            </button>
          ))}
        </Menu>
      )}
    </span>
  );
}

const KEY = "ns.canvas.inspectorWidth";

/** The width of the page the canvas is on (0 until it's drawn), and of the inspector, as last dragged. */
export function useCanvasRoom(tools: (page: number) => number) {
  const [body, setBody] = useState<HTMLElement | null>(null);
  const [page, setPage] = useState(0);
  const [asked, setAsked] = useState<number | null>(() => {
    try {
      return Number(localStorage.getItem(KEY)) || null;
    } catch {
      return null;
    }
  });
  useEffect(() => {
    if (!body) return;
    setPage(body.clientWidth);
    const ro = new ResizeObserver(() => setPage(body.clientWidth));
    ro.observe(body);
    return () => ro.disconnect();
  }, [body]);
  const width = page ? inspectorWidth(asked, page, tools(page)) : INSPECTOR.usual;
  const ask = (w: number | null) => {
    setAsked(w);
    try {
      if (w === null) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, String(Math.round(w)));
    } catch {
      /* not remembered */
    }
  };
  return { ref: setBody, page, width, ask };
}

/** The edge between the canvas and the inspector: drag it, or use the arrow keys; double-click for the usual width. */
export function InspectorEdge({ width, onWidth }: { width: number; onWidth(w: number | null): void }) {
  const [from, setFrom] = useState<{ x: number; width: number } | null>(null);
  return (
    <div
      className={from ? "pc-split on" : "pc-split"}
      role="separator"
      aria-orientation="vertical"
      aria-label="Inspector width"
      aria-valuenow={width}
      aria-valuemin={INSPECTOR.min}
      aria-valuemax={INSPECTOR.max}
      tabIndex={0}
      title="Drag to make the inspector wider or narrower; double-click for its usual width"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setFrom({ x: e.clientX, width });
      }}
      onPointerMove={(e) => from && e.clientX !== from.x && onWidth(from.width + from.x - e.clientX)}
      onPointerUp={() => setFrom(null)}
      onPointerCancel={() => setFrom(null)}
      onDoubleClick={() => onWidth(null)}
      onKeyDown={(e) => {
        const by = e.key === "ArrowLeft" ? 20 : e.key === "ArrowRight" ? -20 : 0;
        if (!by) return;
        e.preventDefault();
        onWidth(width + by);
      }}
      data-testid="inspector-edge"
    />
  );
}

/** Somebody else saved this pipeline while it was being edited here. Nothing is saved until one is picked. */
export function ConflictDialog({ base, theirs, busy, onKeep, onLoad, onSave }: { base: Pipeline; theirs: Pipeline; busy: boolean; onKeep(): void; onLoad(): void; onSave(): void }) {
  const { changes } = diffPipelines(base, theirs);
  return (
    <Modal title={`${theirs.name} was changed somewhere else`} onClose={onKeep} testId="save-conflict">
      <p>It was saved after you started editing it: in another window, by the Assistant or with the ns command. Your changes haven't been saved.</p>
      {changes.length > 0 ? (
        <>
          <p style={{ marginBottom: 4 }}>What changed there:</p>
          <ul style={{ marginTop: 0, maxHeight: 220, overflow: "auto" }}>
            {changes.map((c, i) => (
              <li key={i}>{c.text}</li>
            ))}
          </ul>
        </>
      ) : (
        <p>Only its name, its texts or where its boxes are changed there.</p>
      )}
      <p className="dim small">Load theirs drops your changes. Save mine anyway replaces theirs, which you can still get back under More → Versions.</p>
      <div className="row">
        <span className="grow" />
        <button onClick={onKeep} data-testid="conflict-keep">
          Keep editing
        </button>
        <button disabled={busy} onClick={onLoad} data-testid="conflict-load">
          Load theirs
        </button>
        <button className="danger" disabled={busy} onClick={onSave} data-testid="conflict-save">
          Save mine anyway
        </button>
      </div>
    </Modal>
  );
}
