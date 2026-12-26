import type { KeyboardEvent } from "react";

/** Arrow keys inside tab lists, menus and groups of radio buttons made of buttons. */

/** Where a key moves to from `at` in a list of `n` (wrapping round), or null when it isn't one of ours. */
export function nextIndex(key: string, at: number, n: number): number | null {
  if (!n) return null;
  if (key === "ArrowRight" || key === "ArrowDown") return (at + 1) % n;
  if (key === "ArrowLeft" || key === "ArrowUp") return (at - 1 + n) % n;
  if (key === "Home") return 0;
  if (key === "End") return n - 1;
  return null;
}

/** For the container's onKeyDown: moves the focus among its enabled `role` children, and with `press` picks the one it lands on (radio buttons). */
export function rove(e: KeyboardEvent<HTMLElement>, role: "tab" | "radio" | "menuitem" | "option", press = false) {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(`[role=${role}]`)].filter((x) => !(x as HTMLButtonElement).disabled);
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  const to = nextIndex(e.key, at, items.length);
  if (to === null) return;
  e.preventDefault();
  items[to]!.focus();
  if (press && to !== at) items[to]!.click();
}
