/** Theme: dark (the default), light, or follow Windows. Stored per machine in localStorage. */

export type Theme = "light" | "dark" | "system";
const KEY = "ns.theme";

export function getTheme(): Theme {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "system" ? v : "dark";
  } catch {
    return "dark";
  }
}

export function applyTheme(t: Theme = getTheme()) {
  document.documentElement.setAttribute("data-theme", t);
}

export function setTheme(t: Theme) {
  try {
    if (t === "dark") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, t);
  } catch {}
  applyTheme(t);
}
