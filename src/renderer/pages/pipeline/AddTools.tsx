import { useEffect, useState, type DragEvent } from "react";
import { STEP_KINDS, SUB_TOOL, TOOL_GROUPS, TRIGGER_TOOL, type StepKind } from "./types";

/** What a tool drags: a step kind, "trigger" or "subpipeline". */
export const DRAG_TYPE = "application/x-ns-kind";
const KEY = "ns.canvas.toolsCollapsed";

function loadCollapsed(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * The Add panel on the left of the canvas in Edit: every kind with its help text. Click to add, or
 * drag onto the canvas to drop it where you want it. It folds to a strip of glyphs, and starts folded
 * on a narrow page (`narrow`), where opening it is for now and doesn't change what's remembered.
 */
export function ToolPanel({ onAdd, onArrange, canArrange, arrangeTip, narrow }: { onAdd(kind: StepKind | "trigger" | "subpipeline"): void; onArrange(): void; canArrange: boolean; arrangeTip: string; narrow?: boolean }) {
  const [folded, setCollapsed] = useState(loadCollapsed);
  const [openNow, setOpenNow] = useState(false);
  useEffect(() => setOpenNow(false), [narrow]);
  const collapsed = narrow ? !openNow : folded;
  const toggle = () => {
    if (narrow) return setOpenNow(!openNow);
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem(KEY, next ? "1" : "0");
    } catch {
      /* not remembered */
    }
  };
  const tool = (kind: StepKind | "trigger" | "subpipeline", label: string, glyph: string, help: string) => (
    <button
      key={kind}
      className="pc-tool"
      title={collapsed ? `${label}: ${help}` : help}
      aria-label={label}
      draggable
      onDragStart={(e: DragEvent) => {
        e.dataTransfer.setData(DRAG_TYPE, kind);
        e.dataTransfer.effectAllowed = "copy";
      }}
      onClick={() => onAdd(kind)}
      data-testid={`add-${kind}`}
    >
      <span className="pc-tool-glyph" aria-hidden="true">
        {glyph}
      </span>
      {!collapsed && <span className="pc-tool-label">{label}</span>}
      {!collapsed && <span className="pc-tool-help">{help}</span>}
    </button>
  );
  return (
    <aside className={collapsed ? "pc-tools collapsed" : "pc-tools"} data-testid="palette" aria-label="Add">
      <div className="pc-tools-top">
        {!collapsed && <strong>Add</strong>}
        <button className="ghost small" onClick={toggle} aria-expanded={!collapsed} title={collapsed ? "Show the Add panel" : "Fold the Add panel"} aria-label={collapsed ? "Show the Add panel" : "Fold the Add panel"} data-testid="palette-collapse">
          {collapsed ? "»" : "«"}
        </button>
      </div>
      {TOOL_GROUPS.map((g) => (
        <div key={g.group} className="pc-tool-group">
          {!collapsed && <div className="pc-tool-head">{g.label}</div>}
          {g.group === "start" && tool("trigger", TRIGGER_TOOL.label, TRIGGER_TOOL.glyph, TRIGGER_TOOL.help)}
          {g.kinds.map((k) => {
            const d = STEP_KINDS.find((x) => x.kind === k)!;
            return tool(d.kind, d.label, d.glyph, d.help);
          })}
        </div>
      ))}
      <div className="pc-tool-group">
        {!collapsed && <div className="pc-tool-head">Tidy</div>}
        {tool("subpipeline", SUB_TOOL.label, SUB_TOOL.glyph, SUB_TOOL.help)}
      </div>
      <hr />
      <button className="pc-tool" disabled={!canArrange} title={arrangeTip} aria-label="Auto-arrange" onClick={onArrange} data-testid="auto-arrange">
        <span className="pc-tool-glyph" aria-hidden="true">
          ▦
        </span>
        {!collapsed && <span className="pc-tool-label">Auto-arrange</span>}
      </button>
      {!collapsed && <p className="dim small">Click to add, or drag onto the canvas.</p>}
    </aside>
  );
}
