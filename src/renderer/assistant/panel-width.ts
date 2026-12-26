import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

/** How wide the docked Assistant is: dragged, set with the arrow keys, and remembered on this PC. */

/** The side panel's width: dragged by its left edge, kept per machine. */
const WIDTH_KEY = "ns.assistantWidth";

const DEFAULT_WIDTH = 380;

export const MIN_WIDTH = 300;

const maxWidth = () => Math.max(MIN_WIDTH, window.innerWidth - 320);

const clampWidth = (w: number) => Math.round(Math.min(maxWidth(), Math.max(MIN_WIDTH, w)));

const storedWidth = () => {
  const w = Number(localStorage.getItem(WIDTH_KEY));
  return Number.isFinite(w) && w > 0 ? clampWidth(w) : DEFAULT_WIDTH;
};

/** Width state for the side panel, with handlers for the drag handle on its left edge. */
export function usePanelWidth() {
  const [width, setWidth] = useState(storedWidth);
  const drag = useRef<{ x: number; w: number } | null>(null);
  const save = (w: number) => {
    if (w === DEFAULT_WIDTH) localStorage.removeItem(WIDTH_KEY);
    else localStorage.setItem(WIDTH_KEY, String(w));
  };
  // Keep it on screen when the window shrinks.
  useEffect(() => {
    const fit = () => setWidth((w) => clampWidth(w));
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  const handle = {
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { x: e.clientX, w: width };
      document.body.classList.add("as-resizing");
    },
    onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
      if (!drag.current) return;
      setWidth(clampWidth(drag.current.w + drag.current.x - e.clientX));
    },
    onPointerUp: (e: PointerEvent<HTMLDivElement>) => {
      if (!drag.current) return;
      drag.current = null;
      e.currentTarget.releasePointerCapture(e.pointerId);
      document.body.classList.remove("as-resizing");
      setWidth((w) => (save(w), w));
    },
    onDoubleClick: () => {
      setWidth(DEFAULT_WIDTH);
      save(DEFAULT_WIDTH);
    },
    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
      const step = e.shiftKey ? 80 : 20;
      const d = e.key === "ArrowLeft" ? step : e.key === "ArrowRight" ? -step : 0;
      if (!d) return;
      e.preventDefault();
      const w = clampWidth(width + d);
      setWidth(w);
      save(w);
    },
  };
  return { width, handle };
}
