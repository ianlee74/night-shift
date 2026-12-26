import { useCallback, useEffect, useMemo, useState } from "react";
import type { AppStatus } from "../shared/protocol";
import { Menu, Suggestions, type ModelsByProvider } from "./components";
import { ErrorBoundary } from "./ErrorBoundary";
import { cls, NavContext, onAskInAssistant, onDesignInAssistant, onRunInAssistant, PAGES, ProjectContext, sectionOf, call, useAction, useCall, ViewingContext, type Nav, type PageId, type Params, type ProjectScope, type Viewing } from "./lib";
import { SideNav } from "./SideNav";
import { Help } from "./pages/Help";
import { TitleBar } from "./TitleBar";
import { LeaveDialog } from "./LeaveDialog";
import { leaving, unsavedLabels, watchUnsaved } from "./unsaved";
import { WindowControls } from "./WindowControls";
import { rove } from "./roving";
import { Overview } from "./pages/Overview";
import { Assistant } from "./assistant/Assistant";
import { Pipelines } from "./pages/Pipelines";
import { Projects } from "./pages/Projects";
import { Settings } from "./pages/Settings";
import { Spend } from "./pages/Spend";
import { Work } from "./pages/Work";

/**
 * The shell: the title bar, navigation for every page, the global pause, and the command palette (Ctrl+K).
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
    const offs = [window.nightShift.on("app.status", (s) => setStatus(s as AppStatus)), window.nightShift.on("app.ready", () => void refresh()), window.nightShift.on("app.paused", () => void refresh())];
    return () => offs.forEach((off) => off());
  }, [refresh]);
  return { status, error };
}

export function App() {
  const [where, setWhere] = useState<{ page: PageId; params: Params; n: number }>({ page: "overview", params: {}, n: 0 });
  const [palette, setPalette] = useState(false);
  /** What the page has open (a pipeline, a work item), for the Assistant. */
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const { status, error } = useStatus();
  const needs = useCall<{ pipeline?: string }[]>("needs.list", {}, ["needs.changed", "work.changed", "app.ready"]);
  const suggestions = useSuggestions();
  const project = useProjectScope();
  const paused = status?.paused ?? false;
  // Projects paused on their own. Removed ones are left out.
  const pausedProjects = (status?.pausedProjects ?? []).flatMap((id) => project.projects.filter((x) => x.id === id));
  const herePaused = !!project.id && pausedProjects.some((x) => x.id === project.id);
  // Pipeline names, for the Pause all menu.
  const pipelineNames = useCall<{ id: string; name: string; running?: boolean }[]>("pipeline.list", {}, ["config.changed", "app.ready"]);
  const openPipeline = (pipelineNames.data ?? []).find((x) => x.id === viewing?.pipeline);
  const openCanPause = !!openPipeline && !!openPipeline.running && !(status?.pausedPipelines ?? []).includes(openPipeline.id);
  const [askPause, setAskPause] = useState(false);
  const pausing = useAction();
  const pause = (id?: string) => {
    setAskPause(false);
    void pausing.run(() => call("app.pause", id ? { project: id } : {}));
  };
  const resume = (id?: string) => void pausing.run(() => call("app.resume", id ? { project: id } : {}));
  const pausePipeline = (id: string) => {
    setAskPause(false);
    void pausing.run(() => call("pipeline.pause", { id }));
  };
  // Nothing to pause until a pipeline has been started. While the list isn't in (or failed), the button stays.
  const nothingRuns = !!pipelineNames.data && !pipelineNames.data.some((x) => x.running);
  const showPause = paused || herePaused || !nothingRuns;
  // With a project chosen or a pipeline open, Pause all asks first: the pipeline, this project, or everything.
  const canAsk = !!project.id || openCanPause;
  const togglePause = () => (paused ? resume() : herePaused ? resume(project.id!) : canAsk ? setAskPause((v) => !v) : pause());

  const nav: Nav = useMemo(() => ({ page: where.page, params: where.params, go: (page, params = {}) => leaving(() => setWhere((w) => ({ page, params, n: w.n + 1 }))) }), [where]);

  // The app itself closes on Alt+F4, from the taskbar and to update: it's told what would be lost.
  useEffect(() => {
    const tell = () => void window.nightShift.unsaved?.(unsavedLabels());
    tell();
    return watchUnsaved(tell);
  }, []);

  // A clicked desktop notification opens its page ("needs" or "work"), on its item when it names one.
  useEffect(
    () =>
      window.nightShift.on("app.navigate", (d) => {
        const page = (d as { page?: string })?.page;
        const work = (d as { work?: number })?.work;
        const id = page === "needs" ? "needs" : page === "work" ? "work" : page === "overview" ? "overview" : null;
        if (id && PAGES.some((x) => x.id === id)) leaving(() => setWhere((w) => ({ page: id as PageId, params: work ? { id: String(work) } : {}, n: w.n + 1 })));
      }),
    [],
  );

  // Pipelines → New pipeline → Describe it to the Assistant opens the Assistant full screen (which starts a new conversation, designing).
  useEffect(() => onDesignInAssistant(() => setPalette(true)), []);
  // Pipelines → New pipeline → Copy a pipeline opens it too (which asks, in a new conversation, for a review of the copy).
  useEffect(() => onAskInAssistant(() => setPalette(true)), []);
  useEffect(() => onRunInAssistant(() => setPalette(true)), []);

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

  const needCount = (needs.data ?? []).filter((n) => project.has(n.pipeline)).length;
  const p = where.page;
  const section = sectionOf(p);
  // The key remounts a page when it's opened again with new parameters.
  const key = `${p}:${where.n}`;
  return (
    <NavContext.Provider value={nav}>
      <Suggestions.Provider value={suggestions}>
       <ProjectContext.Provider value={project}>
        <ViewingContext.Provider value={setViewing}>
        <div className="app">
        <ErrorBoundary fallback={(_, reset) => <BrokenTitleBar onRetry={reset} />}>
          <TitleBar assistantOpen={palette} onAssistant={() => setPalette((v) => !v)} />
        </ErrorBoundary>
        <div className="shell">
          <ErrorBoundary fallback={(e, reset) => <BrokenPart what="The menu" error={e} onRetry={reset} className="side rail" />}>
            <SideNav section={section} needCount={needCount} project={project} nav={nav} />
          </ErrorBoundary>
          <main className="main">
            <header className="top">
              <h1>{section.label}</h1>
              {project.name && (
                <span className="top-project dim" data-testid="header-project" title="The project the app is showing. Change it from the avatar at the top of the menu.">
                  · {project.name}
                </span>
              )}
              <span className="grow" />
              {error && <span className="bad small">Engine: {error}</span>}
              {pausing.error && <span className="bad small" role="alert">Couldn't change the pause: {pausing.error}</span>}
              {!paused &&
                pausedProjects
                  .filter((x) => x.id !== project.id)
                  .map((x) => (
                    <button key={x.id} className="pause on" onClick={() => resume(x.id)} title={`${x.name} is paused: nothing new starts in its pipelines. Click to resume it.`} data-testid={`resume-${x.id}`}>
                      {x.name} paused · Resume
                    </button>
                  ))}
              {showPause && <span className="pause-wrap">
                <button
                  className={paused || herePaused ? "pause on" : "pause"}
                  onClick={togglePause}
                  disabled={!status}
                  aria-haspopup={canAsk && !paused && !herePaused ? "menu" : undefined}
                  aria-expanded={canAsk && !paused && !herePaused ? askPause : undefined}
                  title={herePaused && !paused ? `${project.name} is paused: nothing new starts in its pipelines.` : "Pause: no new work starts. Running turns finish."}
                  data-testid="pause"
                >
                  {paused ? "Paused · Resume" : herePaused ? `${project.name} paused · Resume` : "Pause all"}
                </button>
                {askPause && canAsk && !paused && !herePaused && (
                  <Menu className="pause-ask" label="What to pause" testId="pause-ask" onClose={() => setAskPause(false)}>
                    {openCanPause && (
                      <button role="menuitem" title="Pause: take in nothing new. Items already in it run through to the end. To hold them too, use Stop." onClick={() => pausePipeline(openPipeline!.id)} data-testid="pause-pipeline-only">
                        Pause {openPipeline!.name} only
                      </button>
                    )}
                    {project.id && (
                      <button role="menuitem" onClick={() => pause(project.id!)} data-testid="pause-project">
                        Pause {project.name} only
                      </button>
                    )}
                    <button role="menuitem" onClick={() => pause()} data-testid="pause-everything">
                      {project.id ? "Pause all projects" : "Pause everything"}
                    </button>
                    <button role="menuitem" className="ghost" onClick={() => setAskPause(false)}>
                      Cancel
                    </button>
                  </Menu>
                )}
              </span>}
            </header>
            {status?.focus && status.focus.length > 0 && (
              <div className="banner small" role="status" data-testid="focus-banner" style={{ padding: "6px 12px" }}>
                Running only: {status.focus.join(", ")} (ns run --only){" "}
                <button onClick={() => void pausing.run(() => call("pipeline.focus", { ids: null }))} data-testid="focus-clear">
                  Run all
                </button>
              </div>
            )}
            {section.views.length > 1 && (
              <div className="views" role="tablist" aria-label={`${section.label} views`} onKeyDown={(e) => rove(e, "tab")}>
                {section.views.map((v) => (
                  <button key={v.id} role="tab" aria-selected={v.id === p} tabIndex={v.id === p ? 0 : -1} className={cls("view", v.id === p && "on")} onClick={() => nav.go(v.id)} data-testid={`view-${v.id}`}>
                    {v.label}
                    {v.id === "needs" && needCount > 0 && <span className="badge amber">{needCount}</span>}
                  </button>
                ))}
              </div>
            )}
            <ErrorBoundary key={key} onHome={() => nav.go("overview")}>
            {p === "overview" ? (
              <Overview key={key} />
            ) : p === "projects" ? (
              <Projects key={key} />
            ) : p === "work" || p === "needs" ? (
              <Work key={key} />
            ) : p === "runs" || p === "usage" ? (
              <Spend key={key} />
            ) : p === "pipelines" ? (
              <Pipelines key={key} />
            ) : p === "help" ? (
              <Help key={key} />
            ) : (
              <Settings key={key} status={status} />
            )}
            </ErrorBoundary>
          </main>
          <ErrorBoundary fallback={(e, reset) => (palette ? <BrokenPart what="The Assistant" error={e} onRetry={reset} onClose={() => (reset(), setPalette(false))} className="assistant" /> : null)}>
            <Assistant open={palette} onClose={() => setPalette(false)} paused={paused} viewing={viewing} />
          </ErrorBoundary>
        </div>
        </div>
        <LeaveDialog />
        </ViewingContext.Provider>
       </ProjectContext.Provider>
      </Suggestions.Provider>
    </NavContext.Provider>
  );
}

/** Stands in for a part of the shell that failed, so the page and the rest of the window keep working. */
function BrokenPart({ what, error, onRetry, onClose, className }: { what: string; error: Error; onRetry(): void; onClose?(): void; className?: string }) {
  return (
    <aside className={className} role="alert" data-testid="part-error">
      <p className="bad small">{what} hit a problem.</p>
      <p className="dim small">{error.message}</p>
      <button onClick={onRetry}>Try again</button>
      {onClose && <button onClick={onClose}>Close</button>}
    </aside>
  );
}

/** The window can still be moved, minimized and closed without its title bar. */
function BrokenTitleBar({ onRetry }: { onRetry(): void }) {
  return (
    <header className="titlebar">
      <span className="tb-name">Night Shift</span>
      <button className="tb-update" onClick={onRetry}>
        Title bar failed · Try again
      </button>
      <span className="grow" />
      <WindowControls />
    </header>
  );
}

/**
 * What settings fields suggest while typing: the configured providers' models, and the outputs
 * pipelines' steps already use.
 */
function useSuggestions(): Record<string, string[]> {
  const models = useCall<ModelsByProvider>("models.list", {}, ["config.changed", "app.ready"]);
  const pipelines = useCall<{ steps?: { outputs?: string[] }[] }[]>("pipeline.list", {}, ["config.changed", "app.ready"]);
  return useMemo(() => {
    const model = new Set<string>();
    for (const p of Object.values(models.data ?? {})) for (const m of p.models) if (!m.hidden) model.add(m.id);
    const kind = new Set<string>();
    for (const p of pipelines.data ?? []) for (const st of p.steps ?? []) for (const o of st.outputs ?? []) kind.add(o);
    return { model: [...model].sort(), kind: [...kind].sort() };
  }, [models.data, pipelines.data]);
}

/** The project switcher's state: the choice is kept on this machine; a removed project falls back to all. */
function useProjectScope(): ProjectScope {
  const projects = useCall<{ id: string; name: string; description?: string }[]>("project.list", {}, ["config.changed", "app.ready"]);
  const pipelines = useCall<{ id: string; project?: string }[]>("pipeline.list", {}, ["config.changed", "app.ready"]);
  const iconList = useCall<Record<string, string>>("project.icons", {}, ["config.changed", "app.ready"]);
  const [chosen, setChosen] = useState<string | null>(() => {
    try {
      return localStorage.getItem("ns.project");
    } catch {
      return null;
    }
  });
  return useMemo(() => {
    const list = projects.data ?? [];
    const cur = list.find((x) => x.id === chosen) ?? null;
    const of = new Map((pipelines.data ?? []).map((x) => [x.id, x.project]));
    return {
      id: cur?.id ?? null,
      name: cur?.name ?? null,
      projects: list,
      icons: iconList.data ?? {},
      has: (pl) => !cur || (!!pl && of.get(pl) === cur.id),
      hasWorker: (w) => !cur || !w?.project || w.project === cur.id,
      of: (pl) => list.find((x) => x.id === (pl ? of.get(pl) : undefined)) ?? null,
      set: (id) =>
        leaving(() => {
          try {
            if (id) localStorage.setItem("ns.project", id);
            else localStorage.removeItem("ns.project");
          } catch {}
          setChosen(id);
        }),
    };
  }, [projects.data, pipelines.data, iconList.data, chosen]);
}
