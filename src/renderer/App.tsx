import { useCallback, useEffect, useMemo, useState } from "react";
import type { AppStatus } from "../shared/protocol";
import { Suggestions, type ModelsByProvider } from "./components";
import { cls, NavContext, PAGES, SECTIONS, sectionOf, useCall, type Nav, type PageId, type Params } from "./lib";
import { Flow } from "./pages/Flow";
import { Lanes } from "./pages/Lanes";
import { Overview } from "./pages/Overview";
import { Assistant } from "./assistant/Assistant";
import { Pipelines } from "./pages/Pipelines";
import { Settings } from "./pages/Settings";
import { Spend } from "./pages/Spend";
import { Work } from "./pages/Work";

/**
 * The shell: navigation for every page, the global pause, and the command palette (Ctrl+K).
 * Pages talk to the engine only through window.nightShift.call/on.
 */

function useStatus() {
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    const r = await window.nightShift.call<AppStatus>("app.status");
    if (r.ok) {
      setStatus(r.result);
      setError(null);
    } else setError(r.error.message);
  }, []);
  useEffect(() => {
    void refresh();
    const offs = [window.nightShift.on("app.status", (s) => setStatus(s as AppStatus)), window.nightShift.on("app.ready", () => void refresh())];
    return () => offs.forEach((off) => off());
  }, [refresh]);
  return { status, error };
}

export function App() {
  const [where, setWhere] = useState<{ page: PageId; params: Params; n: number }>({ page: "overview", params: {}, n: 0 });
  const [palette, setPalette] = useState(false);
  const { status, error } = useStatus();
  const needs = useCall<unknown[]>("needs.list", {}, ["needs.changed", "work.changed", "app.ready"]);
  const suggestions = useSuggestions();
  const paused = status?.paused ?? false;
  const togglePause = () => void window.nightShift.call(paused ? "app.resume" : "app.pause");

  const nav: Nav = useMemo(() => ({ page: where.page, params: where.params, go: (page, params = {}) => setWhere((w) => ({ page, params, n: w.n + 1 })) }), [where]);

  // A clicked desktop notification opens its page ("needs" or "work").
  useEffect(
    () =>
      window.nightShift.on("app.navigate", (d) => {
        const page = (d as { page?: string })?.page;
        const id = page === "needs" ? "needs" : page === "work" ? "work" : page === "overview" ? "overview" : null;
        if (id && PAGES.some((x) => x.id === id)) setWhere((w) => ({ page: id as PageId, params: {}, n: w.n + 1 }));
      }),
    [],
  );

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  const needCount = needs.data?.length ?? 0;
  const p = where.page;
  const section = sectionOf(p);
  // The key remounts a page when it's opened again with new parameters.
  const key = `${p}:${where.n}`;
  return (
    <NavContext.Provider value={nav}>
      <Suggestions.Provider value={suggestions}>
        <div className="shell">
          <nav className="side" aria-label="Sections">
            {SECTIONS.map((s) => (
              <button key={s.id} className={cls("nav", s.id === section.id && "on")} aria-current={s.id === section.id ? "page" : undefined} onClick={() => nav.go(s.views[0].id)}>
                {s.label}
                {s.id === "work" && needCount > 0 && (
                  <span className="badge amber" title={`${needCount} waiting for you`}>
                    {needCount}
                  </span>
                )}
              </button>
            ))}
          </nav>
          <main className="main">
            <header className="top">
              <h1>{section.label}</h1>
              <span className="grow" />
              {error && <span className="bad small">Engine: {error}</span>}
              <button className={cls("ghost", palette && "on")} onClick={() => setPalette((v) => !v)} aria-pressed={palette} title="Assistant (Ctrl+K)" data-testid="assistant-toggle">
                Assistant <span className="kbd">Ctrl K</span>
              </button>
              <button className={paused ? "pause on" : "pause"} onClick={togglePause} disabled={!status} title="Global pause: no new work starts anywhere. Running turns finish.">
                {paused ? "Paused · Resume" : "Pause all"}
              </button>
            </header>
            {section.views.length > 1 && (
              <div className="views" role="tablist" aria-label={`${section.label} views`}>
                {section.views.map((v) => (
                  <button key={v.id} role="tab" aria-selected={v.id === p} className={cls("view", v.id === p && "on")} onClick={() => nav.go(v.id)} data-testid={`view-${v.id}`}>
                    {v.label}
                    {v.id === "needs" && needCount > 0 && <span className="badge amber">{needCount}</span>}
                  </button>
                ))}
              </div>
            )}
            {p === "overview" ? (
              <Overview key={key} />
            ) : p === "flow" ? (
              <Flow key={key} />
            ) : p === "lanes" ? (
              <Lanes key={key} />
            ) : p === "work" || p === "needs" || p === "verify" ? (
              <Work key={key} />
            ) : p === "runs" || p === "usage" ? (
              <Spend key={key} />
            ) : p === "pipelines" ? (
              <Pipelines key={key} />
            ) : (
              <Settings key={key} status={status} />
            )}
          </main>
          <Assistant open={palette} onClose={() => setPalette(false)} paused={paused} />
        </div>
      </Suggestions.Provider>
    </NavContext.Provider>
  );
}

/**
 * What settings fields suggest while typing: the configured providers' models, and the kinds of
 * work and results already in use by workers and pipelines.
 */
function useSuggestions(): Record<string, string[]> {
  const models = useCall<ModelsByProvider>("models.list", {}, ["config.changed", "app.ready"]);
  const workers = useCall<{ accepts?: { type: string }[]; config?: Record<string, unknown> }[]>("worker.list", {}, ["config.changed", "app.ready"]);
  const pipelines = useCall<{ routes?: { type: string }[] }[]>("pipeline.list", {}, ["config.changed", "app.ready"]);
  return useMemo(() => {
    const model = new Set<string>();
    for (const p of Object.values(models.data ?? {})) for (const m of p.models) model.add(m.id);
    const kind = new Set<string>();
    for (const w of workers.data ?? []) for (const a of w.accepts ?? []) if (a.type) kind.add(a.type);
    for (const p of pipelines.data ?? []) for (const r of p.routes ?? []) if (r.type) kind.add(r.type);
    return { model: [...model].sort(), kind: [...kind].sort() };
  }, [models.data, workers.data, pipelines.data]);
}
