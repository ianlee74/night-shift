import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

/**
 * Small helpers shared by the pages: calling the engine, live-reloading data on push topics,
 * navigation between pages, and formatting.
 */

export class CallError extends Error {}

/** Calls an engine command; throws its message on failure. */
export async function call<T = unknown>(cmd: string, args?: unknown): Promise<T> {
  const r = await window.nightShift.call<T>(cmd, args);
  if (!r.ok) throw new CallError(r.error.message);
  return r.result;
}

/** Topics that mean "the work or its config changed". */
export const LIVE = ["work.changed", "needs.changed", "config.changed", "app.ready"];

/**
 * Loads a command's result and reloads it (debounced) when any of `topics` is pushed. `deps`
 * changes reload too. `every` adds a slow timer for figures that age without events.
 */
export function useCall<T>(cmd: string | null, args?: unknown, topics: string[] = LIVE, every = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const key = JSON.stringify(args ?? null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!cmd) return;
    const n = ++seq.current;
    setLoading(true);
    const r = await window.nightShift.call<T>(cmd, args);
    if (n !== seq.current) return;
    setLoading(false);
    if (r.ok) {
      setData(r.result);
      setError(null);
    } else setError(r.error.message);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cmd, key]);
  useEffect(() => {
    void load();
    const soon = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void load(), 200);
    };
    const offs = topics.map((t) => window.nightShift.on(t, soon));
    const slow = every ? setInterval(() => void load(), every) : null;
    return () => {
      offs.forEach((off) => off());
      if (slow) clearInterval(slow);
      if (timer.current) clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, topics.join(",")]);
  return { data, error, loading, reload: load, setData };
}

/** Runs an action, keeping its busy flag and error for the button that started it. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>, ok?: string | ((r: T) => string)): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await fn();
      if (ok) setDone(typeof ok === "function" ? ok(r) : ok);
      return r;
    } catch (e) {
      setError((e as Error).message);
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, done, run, setError, setDone };
}

// ── navigation ──

export const PAGES = [
  { id: "overview", label: "Overview" },
  { id: "flow", label: "Flow" },
  { id: "lanes", label: "Lanes" },
  { id: "work", label: "Work" },
  { id: "needs", label: "Needs you" },
  { id: "verify", label: "Verify" },
  { id: "runs", label: "Runs" },
  { id: "usage", label: "Usage" },
  { id: "pipelines", label: "Pipelines" },
  { id: "settings", label: "Settings" },
] as const;
export type PageId = (typeof PAGES)[number]["id"];

/**
 * The five sections of the side menu. Each holds one or more views (the page ids above); a view
 * opened by id (a link, a notification) lands in its section.
 */
export interface Section {
  id: string;
  label: string;
  views: [{ id: PageId; label: string }, ...{ id: PageId; label: string }[]];
  /** Page ids that open in this section without a tab of their own. */
  also?: PageId[];
}
export const SECTIONS: [Section, ...Section[]] = [
  { id: "home", label: "Home", views: [{ id: "overview", label: "Overview" }] },
  {
    id: "work",
    label: "Work",
    views: [{ id: "work", label: "Work" }],
    also: ["needs", "verify"],
  },
  {
    id: "pipelines",
    label: "Pipelines",
    views: [
      { id: "pipelines", label: "Design" },
      { id: "flow", label: "Live flow" },
      { id: "lanes", label: "Lanes" },
    ],
  },
  {
    id: "spend",
    label: "Spend",
    views: [{ id: "usage", label: "Spend" }],
    also: ["runs"],
  },
  { id: "settings", label: "Settings", views: [{ id: "settings", label: "Settings" }] },
];
export const sectionOf = (page: PageId) => SECTIONS.find((s) => s.views.some((v) => v.id === page) || s.also?.includes(page)) ?? SECTIONS[0];
export type Params = Record<string, string | undefined>;

export interface Nav {
  page: PageId;
  params: Params;
  go(page: PageId, params?: Params): void;
}
export const NavContext = createContext<Nav>({ page: "overview", params: {}, go: () => {} });
export const useNav = () => useContext(NavContext);

// ── formatting ──

export function age(ms: number) {
  if (ms < 0) ms = 0;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 && h < 10 ? `${h}h ${m % 60}m` : `${h}h`;
  return `${Math.round(h / 24)}d`;
}
export const since = (t: number | null | undefined, now = Date.now()) => (t ? age(now - t) : "");

export function money(v: number | null | undefined, digits?: number) {
  if (v === null || v === undefined) return "—";
  const d = digits ?? (Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 1 ? 2 : Math.abs(v) >= 0.01 ? 3 : 4);
  return `$${v.toFixed(d)}`;
}
export function tokens(v: number | null | undefined) {
  if (!v) return "0";
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
  return String(v);
}
export const when = (t: number) => new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
export const ms = (v: number | null | undefined) => (v === null || v === undefined ? "" : v < 1000 ? `${v}ms` : age(v));

export const cls = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(" ");

/** Saves text as a file through a blob link (no Node in the renderer). */
export function download(name: string, text: string, type = "text/csv") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function csv(rows: (string | number | null | undefined)[][]) {
  const cell = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

export async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Ticks every `every` ms, for ages that grow on screen. */
export function useNow(every = 30_000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}

// ── projects ──

/**
 * The project the whole app is showing (the switcher at the top of the side menu), or all of
 * them. Views filter what they list with `has` (by pipeline id) and `hasWorker`; commands that
 * add figures up on the engine take `id` as their `project` argument.
 */
export interface ProjectScope {
  /** The chosen project's id; null for all projects. */
  id: string | null;
  name: string | null;
  projects: { id: string; name: string; description?: string }[];
  /** Whether a pipeline is shown: always when no project is chosen. */
  has(pipeline: string | null | undefined): boolean;
  /** Whether a worker is shown: its own project's, or one every project shares. */
  hasWorker(worker: { project?: string } | null | undefined): boolean;
  /** The project a pipeline is in, for naming it on a row; null when it has none. */
  of(pipeline: string | null | undefined): { id: string; name: string } | null;
  set(id: string | null): void;
}
export const ProjectContext = createContext<ProjectScope>({ id: null, name: null, projects: [], has: () => true, hasWorker: () => true, of: () => null, set: () => {} });
export const useProject = () => useContext(ProjectContext);
