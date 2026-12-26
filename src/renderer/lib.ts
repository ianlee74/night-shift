import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { reloader } from "./reloader";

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
export const LIVE = ["work.changed", "branch.changed", "needs.changed", "config.changed", "app.ready"];

/**
 * Loads a command's result and reloads it when any of `topics` is pushed (at most every 200 ms, and
 * never two at once). Other arguments load again; until their answer is in, `data` is null rather
 * than the last arguments' answer. With `keep` that one stays on screen instead: for lists that
 * grow or are searched as you type. A string keeps it only while the string stays the same: say what
 * the list is about, and only its length may change. `every` adds a slow timer for figures that age without events.
 */
export function useCall<T>(cmd: string | null, args?: unknown, topics: string[] = LIVE, every = 0, { keep = false }: { keep?: boolean | string } = {}) {
  const key = JSON.stringify(args ?? null);
  const forArgs = `${cmd} ${key}`;
  const [held, setHeld] = useState<{ of: string; kept: boolean | string; data: T | null }>({ of: forArgs, kept: keep, data: null });
  const data = held.of === forArgs || (keep !== false && held.kept === keep) ? held.data : null;
  const setData = useCallback((v: T | null) => setHeld({ of: forArgs, kept: keep, data: v }), [forArgs, keep]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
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
    const again = reloader(load, 200);
    again.now();
    const offs = topics.map((t) => window.nightShift.on(t, again.soon));
    const slow = every ? setInterval(again.soon, every) : null;
    return () => {
      offs.forEach((off) => off());
      if (slow) clearInterval(slow);
      again.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, topics.join(",")]);
  return { data, error, loading, reload: load, setData };
}

/** How an action went: its answer, or why it failed. */
export type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Runs an action, keeping its busy flag and error for the button that started it. `run` gives its
 * answer, or undefined when it failed; `attempt` says which, for what must only happen after it
 * worked (an action that answers nothing gives undefined either way).
 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const attempt = useCallback(async <T,>(fn: () => Promise<T>, ok?: string | ((r: T) => string)): Promise<Outcome<T>> => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await fn();
      if (ok) setDone(typeof ok === "function" ? ok(r) : ok);
      return { ok: true, value: r };
    } catch (e) {
      setError((e as Error).message);
      return { ok: false, error: (e as Error).message };
    } finally {
      setBusy(false);
    }
  }, []);
  const run = useCallback(async <T,>(fn: () => Promise<T>, ok?: string | ((r: T) => string)): Promise<T | undefined> => {
    const r = await attempt(fn, ok);
    return r.ok ? r.value : undefined;
  }, [attempt]);
  return { busy, error, done, run, attempt, setError, setDone };
}

// ── navigation ──

export { PAGES, SECTIONS, sectionOf, type PageId, type Section } from "../shared/nav";
import type { PageId } from "../shared/nav";
export type Params = Record<string, string | undefined>;

export interface Nav {
  page: PageId;
  params: Params;
  go(page: PageId, params?: Params): void;
}
export const NavContext = createContext<Nav>({ page: "overview", params: {}, go: () => {} });
export const useNav = () => useContext(NavContext);

/**
 * What the owner has open on the current page, beyond the page itself: the pipeline on its canvas
 * (and the step or trigger selected on it), or the work item in the inspector. The Assistant sends
 * it with every question, so "this pipeline" means the one on screen.
 */
export interface Viewing {
  pipeline?: string;
  step?: string;
  trigger?: string;
  work?: number;
}
export const ViewingContext = createContext<(v: Viewing | null) => void>(() => {});
/** A page reports what it has open; cleared when the page closes. */
export function useViewing(v: Viewing | null) {
  const set = useContext(ViewingContext);
  const key = JSON.stringify(v);
  useEffect(() => {
    set(v);
    return () => set(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, set]);
}

/**
 * The pipeline editor (a pipeline's canvas) as the Assistant sees it: which pipeline is open, what
 * it holds now (unsaved changes included), and a way to put a change in it as unsaved changes.
 * Kept outside React state so that dragging a box doesn't re-render the app.
 */
export interface PipelineEditor {
  pipeline: string;
  /** The pipeline as it is in the editor. */
  current(): unknown;
  /** Whether it has unsaved changes. */
  dirty(): boolean;
  /** Puts this config in the editor as unsaved changes, in Edit mode. Saves nothing. */
  apply(config: unknown): void;
}
let openEditor: PipelineEditor | null = null;
/** A change waiting for its pipeline's canvas to open. */
let waiting: { pipeline: string; config: unknown } | null = null;
export const pipelineEditor = () => openEditor;
/** Leaves a change for the pipeline's canvas to take when it opens. */
export function offerChange(pipeline: string, config: unknown) {
  waiting = { pipeline, config };
}
/**
 * Pipelines → New pipeline → Describe it to the Assistant: opens the Assistant in a new conversation
 * (or the open one, if it's still empty) designing a pipeline, ready to type. The shell opens the
 * panel; the panel goes full screen, starts designing and, when there is a brief, sends it as the first message.
 */
const DESIGN_EVENT = "ns:design-pipeline";
export function designInAssistant(brief?: string) {
  window.dispatchEvent(new CustomEvent(DESIGN_EVENT, { detail: { brief } }));
}
export function onDesignInAssistant(f: (brief?: string) => void): () => void {
  const h = (e: Event) => f((e as CustomEvent<{ brief?: string } | undefined>).detail?.brief);
  window.addEventListener(DESIGN_EVENT, h);
  return () => window.removeEventListener(DESIGN_EVENT, h);
}

/**
 * Asks the Assistant something about a pipeline, in a new conversation: once that pipeline's canvas
 * is open, the question is sent as if typed there (so the answer can offer changes to it). Used by
 * Pipelines → New pipeline → Copy a pipeline to have a copy into another project reviewed.
 */
export interface AskAbout {
  pipeline: string;
  text: string;
}
const ASK_EVENT = "ns:ask-about-pipeline";
export function askInAssistant(a: AskAbout) {
  window.dispatchEvent(new CustomEvent<AskAbout>(ASK_EVENT, { detail: a }));
}
export function onAskInAssistant(f: (a: AskAbout) => void): () => void {
  const h = (e: Event) => f((e as CustomEvent<AskAbout>).detail);
  window.addEventListener(ASK_EVENT, h);
  return () => window.removeEventListener(ASK_EVENT, h);
}

/**
 * Types a line into the Assistant for the owner and sends it, in a new conversation (or the open
 * one, if nothing has been typed in it). The shell opens the panel.
 */
const RUN_EVENT = "ns:run-in-assistant";
export function runInAssistant(text: string) {
  window.dispatchEvent(new CustomEvent<{ text: string }>(RUN_EVENT, { detail: { text } }));
}
export function onRunInAssistant(f: (text: string) => void): () => void {
  const h = (e: Event) => f((e as CustomEvent<{ text: string }>).detail.text);
  window.addEventListener(RUN_EVENT, h);
  return () => window.removeEventListener(RUN_EVENT, h);
}
/** Work → an item's side panel → Research: the Assistant researches the item. */
export function researchInAssistant(id: number) {
  runInAssistant(`/research ${id}`);
}

/** The canvas registers itself while it's open, and takes a change left for it. */
export function useEditorHandle(h: PipelineEditor) {
  const ref = useRef(h);
  ref.current = h;
  useEffect(() => {
    const me: PipelineEditor = { pipeline: h.pipeline, current: () => ref.current.current(), dirty: () => ref.current.dirty(), apply: (c) => ref.current.apply(c) };
    openEditor = me;
    if (waiting?.pipeline === h.pipeline) {
      const c = waiting.config;
      waiting = null;
      me.apply(c);
    }
    return () => {
      if (openEditor === me) openEditor = null;
    };
  }, [h.pipeline]);
}
/** A short fingerprint of a pipeline config, to tell whether it changed since a change was offered. */
export function fingerprint(v: unknown): string {
  const s = JSON.stringify(v ?? null);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return `${s.length.toString(36)}-${(h >>> 0).toString(36)}`;
}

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
export { when } from "./when";
export const ms = (v: number | null | undefined) => (v === null || v === undefined ? "" : v < 1000 ? `${v}ms` : age(v));

export const cls = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(" ");

/** Saves text as a file through a blob link (no Node in the renderer). */
export function download(name: string, text: string | Uint8Array, type = "text/csv") {
  const url = URL.createObjectURL(new Blob([text as BlobPart], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Saves base64 data as a file. */
export function downloadBase64(name: string, base64: string, type: string) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  download(name, bytes, type);
}

/** A file as a data: URL. */
function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error("The file couldn't be read."));
    r.onload = () => resolve(String(r.result));
    r.readAsDataURL(file);
  });
}

/** A file's bytes as base64. */
export async function fileToBase64(file: Blob): Promise<string> {
  return (await fileToDataUrl(file)).replace(/^data:[^,]*,/, "");
}

/** Any image the browser can decode, scaled to fit 256×256 (never enlarged) and saved as a PNG; returns base64. */
export async function imageToIconPng(file: Blob): Promise<string> {
  // A data: URL, not a blob: one: the page's Content-Security-Policy blocks images from blob:.
  const url = await fileToDataUrl(file);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error("That image couldn't be read."));
    i.src = url;
  });
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) throw new Error("That image couldn't be read.");
  const scale = Math.min(1, 256 / Math.max(w, h));
  const dw = Math.max(1, Math.round(w * scale));
  const dh = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("That image couldn't be read.");
  ctx.drawImage(img, Math.round((256 - dw) / 2), Math.round((256 - dh) / 2), dw, dh);
  return canvas.toDataURL("image/png").replace(/^data:[^,]*,/, "");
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
  /** Project icons as data URLs, by project id; projects without one are missing. */
  icons: Record<string, string>;
  /** Whether a pipeline is shown: always when no project is chosen. */
  has(pipeline: string | null | undefined): boolean;
  /** Whether a worker is shown: its own project's, or one every project shares. */
  hasWorker(worker: { project?: string } | null | undefined): boolean;
  /** The project a pipeline is in, for naming it on a row; null when it has none. */
  of(pipeline: string | null | undefined): { id: string; name: string } | null;
  set(id: string | null): void;
}
export const ProjectContext = createContext<ProjectScope>({ id: null, name: null, projects: [], icons: {}, has: () => true, hasWorker: () => true, of: () => null, set: () => {} });
export const useProject = () => useContext(ProjectContext);
