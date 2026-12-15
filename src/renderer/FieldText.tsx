import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { groupLabel, insertField, openToken, refsIn, type FieldOffer } from "./template";

/** A non-field row the list can also show (e.g. a Slack channel): picking it replaces the whole value. */
export interface ExtraOffer {
  value: string;
  label?: string;
}

/**
 * A text box for text with `{{field}}` placeholders. Typing `{{` (or pressing "Insert field") opens a
 * list of the fields that can exist here, grouped by where they come from; Enter or a click puts
 * `{{name}}` at the caret, replacing the fragment typed. Anything else typed still works. A `{{field}}`
 * that nothing before this step writes is flagged under the box.
 */
export function FieldText({
  value,
  onChange,
  offers,
  known,
  extra,
  multiline,
  placeholder,
  testid,
  ariaLabel,
  className,
  onBlur,
}: {
  value: string;
  onChange(v: string): void;
  offers: FieldOffer[];
  /** The top-level names that exist at this step; fields outside it get a warning. Omit to skip the check. */
  known?: Set<string>;
  extra?: ExtraOffer[];
  multiline?: boolean;
  placeholder?: string;
  testid?: string;
  ariaLabel?: string;
  className?: string;
  /** Called when the box loses focus. */
  onBlur?(): void;
}) {
  const box = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const caret = useRef<number | null>(null);
  const pendingCaret = useRef<number | null>(null);
  // "type": opened by a `{` before the caret; "button": opened by Insert field.
  const [mode, setMode] = useState<"type" | "button" | null>(null);
  const [on, setOn] = useState(0);
  const id = useId();
  const anchor = `--ft${id.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const at = Math.min(caret.current ?? value.length, value.length);
  const tok = mode === "type" ? openToken(value, at) : null;
  const q = (tok?.query ?? "").toLowerCase();
  const fields = (mode === "type" && !tok) || !mode ? [] : offers.filter((o) => !q || o.name.toLowerCase().includes(q));
  const more = !mode || (mode === "type" && !tok) ? [] : (extra ?? []).filter((o) => !q || (o.label ?? o.value).toLowerCase().includes(q) || o.value.toLowerCase().includes(q));
  const rows: ({ kind: "field"; o: FieldOffer } | { kind: "extra"; o: ExtraOffer })[] = [...fields.map((o) => ({ kind: "field" as const, o })), ...more.map((o) => ({ kind: "extra" as const, o }))].slice(0, 100);
  const showing = rows.length > 0;

  useEffect(() => {
    const el = list.current;
    if (!el?.showPopover) return;
    if (showing && !el.matches(":popover-open")) el.showPopover();
    if (!showing && el.matches(":popover-open")) el.hidePopover();
  }, [showing]);
  useEffect(() => setOn(0), [q, mode]);
  useEffect(() => {
    if (showing) list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [on, showing]);
  // After a pick the value changes from code: put the caret just after the inserted `}`.
  useLayoutEffect(() => {
    const el = box.current;
    if (el && pendingCaret.current !== null) {
      el.focus();
      el.setSelectionRange(pendingCaret.current, pendingCaret.current);
      caret.current = pendingCaret.current;
      pendingCaret.current = null;
    }
  }, [value]);

  const pick = (row: (typeof rows)[number]) => {
    if (row.kind === "extra") onChange(row.o.value);
    else {
      const next = insertField(value, at, row.o.name);
      pendingCaret.current = next.caret;
      onChange(next.value);
    }
    setMode(null);
  };
  const sync = (el: HTMLInputElement | HTMLTextAreaElement) => {
    caret.current = el.selectionStart ?? el.value.length;
  };
  const unknown = known ? refsIn(value).filter((r) => !known.has(r)) : [];
  const common = {
    ref: box,
    value,
    placeholder,
    "aria-label": ariaLabel,
    "data-testid": testid,
    className,
    autoComplete: "off",
    style: { anchorName: anchor } as CSSProperties,
    onChange: (e: { target: HTMLInputElement | HTMLTextAreaElement }) => {
      sync(e.target);
      onChange(e.target.value);
      setMode(openToken(e.target.value, caret.current!) ? "type" : null);
    },
    onSelect: (e: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => {
      sync(e.currentTarget);
      if (mode === "type" && !openToken(e.currentTarget.value, caret.current!)) setMode(null);
    },
    onBlur: () => {
      setMode(null);
      onBlur?.();
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (!showing) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const n = rows.length;
        setOn((i) => (e.key === "ArrowDown" ? (i + 1) % n : (i - 1 + n) % n));
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pick(rows[Math.min(on, rows.length - 1)]!);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMode(null);
      }
    },
  };

  let lastGroup = "";
  return (
    <div className="field-text">
      {multiline ? <textarea {...common} /> : <input {...common} />}
      <div className="field-text-bar">
        <button
          type="button"
          className="ghost small insert-field"
          data-testid={testid ? `${testid}-insert` : undefined}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (mode === "button") return setMode(null);
            box.current?.focus();
            setMode("button");
          }}
        >
          Insert field
        </button>
        {unknown.length > 0 && (
          <span className="dim small" data-testid={testid ? `${testid}-unknown` : undefined}>
            {unknown.map((u) => `{{${u}}}`).join(", ")} {unknown.length === 1 ? "isn't" : "aren't"} written before this step
          </span>
        )}
      </div>
      <ul ref={list} id={`${id}-list`} className="suggest-list field-list" role="listbox" popover="manual" style={{ positionAnchor: anchor } as CSSProperties}>
        {rows.map((r, i) => {
          const g = r.kind === "field" ? groupLabel(r.o.group) : "Suggestions";
          const head = g !== lastGroup;
          lastGroup = g;
          return [
            head ? (
              <li key={`g-${g}`} role="presentation" className="group">
                {g}
              </li>
            ) : null,
            <li
              key={r.kind === "field" ? `f-${r.o.name}` : `x-${r.o.value}`}
              role="option"
              aria-selected={i === on}
              className={i === on ? "on" : undefined}
              onMouseDown={(e) => {
                e.preventDefault(); // keep the focus in the box, so its blur doesn't run first
                pick(r);
              }}
              onMouseEnter={() => setOn(i)}
            >
              {r.kind === "field" ? (
                <>
                  <span className="mono">{`{{${r.o.name}}}`}</span>
                  <span className="dim">{r.o.hint}</span>
                </>
              ) : (
                <>
                  <span>{r.o.label ?? r.o.value}</span>
                  {r.o.label && r.o.label !== r.o.value && <span className="dim mono">{r.o.value}</span>}
                </>
              )}
            </li>,
          ];
        })}
      </ul>
    </div>
  );
}
