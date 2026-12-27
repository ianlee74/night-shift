import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { NoteIcon } from "../../icons";
import { placeNote } from "./note-place";

/** How long the pointer may be off both the icon and the note (crossing the gap between them) before it closes. */
const LEAVE_MS = 150;

/**
 * The icon on a box with a customization note. Hovering or clicking it opens the note beside it; leaving
 * the icon and the note closes it, as do Escape and scrolling. The note is drawn outside the canvas
 * (in the dialog it is in, else the page), so the canvas's zoom and edges don't touch it.
 */
export function CustomizationNote({ id, name, note, tabIndex }: { id: string; name: string; note: string; tabIndex?: number }) {
  const [open, setOpen] = useState(false);
  const icon = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const boxId = useId();
  const show = () => {
    clearTimeout(timer.current);
    setOpen(true);
  };
  const leave = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(false), LEAVE_MS);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  useLayoutEffect(() => {
    const el = box.current;
    if (!open || !el || !icon.current) return;
    if (!el.matches(":popover-open")) el.showPopover();
    const r = el.getBoundingClientRect();
    const at = placeNote(icon.current.getBoundingClientRect(), { w: r.width, h: r.height }, { w: window.innerWidth, h: window.innerHeight });
    el.style.left = `${at.left}px`;
    el.style.top = `${at.top}px`;
  }, [open, note]);

  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Only the note closes, not the dialog it is in.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    // The canvas scrolling or zooming moves the icon away; scrolling a long note doesn't.
    const moved = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("scroll", moved, true);
    window.addEventListener("wheel", moved, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("scroll", moved, true);
      window.removeEventListener("wheel", moved, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={icon}
        type="button"
        className="gc-note"
        data-note=""
        aria-label={`Customization note on ${name}`}
        aria-expanded={open}
        aria-describedby={open ? boxId : undefined}
        tabIndex={tabIndex}
        onMouseEnter={show}
        onMouseLeave={leave}
        onFocus={show}
        onBlur={leave}
        onClick={show}
        // Pressing it neither selects or drags the box nor takes the focus, which would hold the note open.
        onPointerDown={(e) => e.button === 0 && e.stopPropagation()}
        onMouseDown={(e) => e.preventDefault()}
        data-testid={`note-${id}`}
      >
        <NoteIcon size={14} />
      </button>
      {open &&
        createPortal(
          <div
            ref={box}
            id={boxId}
            className="gc-notebox"
            role="note"
            popover="manual"
            data-note=""
            onMouseEnter={show}
            onMouseLeave={leave}
            // React passes events on to the box the icon is on: keep them from dragging it or panning.
            onPointerDown={(e) => e.stopPropagation()}
            data-testid={`note-box-${id}`}
          >
            <strong>Customization note</strong>
            <p>{note}</p>
          </div>,
          icon.current?.closest("dialog") ?? document.body,
        )}
    </>
  );
}
