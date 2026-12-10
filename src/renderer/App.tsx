import { useCallback, useEffect, useMemo, useState } from "react";
import type { AppStatus } from "../shared/protocol";
import { Suggestions, type ModelsByProvider } from "./components";
import { cls, NavContext, onAskInAssistant, onDesignInAssistant, PAGES, ProjectContext, SECTIONS, sectionOf, useCall, ViewingContext, type Nav, type PageId, type Params, type ProjectScope, type Viewing } from "./lib";
import { LimitsMeter } from "./LimitsMeter";
import { Help } from "./pages/Help";
import { TitleBar } from "./TitleBar";
import { Overview } from "./pages/Overview";
import { Assistant } from "./assistant/Assistant";
import { Pipelines } from "./pages/Pipelines";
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
  const needs = useCall<unknown[]>("needs.list", {}, ["needs.changed", "work.changed", "app.ready"]);
  const suggestions = useSuggestions();
  const project = useProjectScope();
  const paused = status?.paused ?? false;
  // Projects paused on their own. Removed ones are left out.
  const pausedProjects = (status?.pausedProjects ?? []).flatMap((id) => project.projects.filter((x) => x.id === id));
  const herePaused = !!project.id && pausedProjects.some((x) => x.id === project.id);
  // Pipelines paused on their own, in the chosen project. Removed ones are left out.
  const pipelineNames = useCall<{ id: string; name: string }[]>("pipeline.list", {}, ["config.changed", "app.ready"]);
  const pausedPipelines = (status?.pausedPipelines ?? []).flatMap((id) => (pipelineNames.data ?? []).filter((x) => x.id === id && project.has(id)));
  const openPipeline = (pipelineNames.data ?? []).find((x) => x.id === viewing?.pipeline);
  const openCanPause = !!openPipeline && !(status?.pausedPipelines ?? []).includes(openPipeline.id);
  const [askPause, setAskPause] = useState(false);
  const pause = (id?: string) => {
    setAskPause(false);
    void window.nightShift.call("app.pause", id ? { project: id } : {});
  };
  const resume = (id?: string) => void window.nightShift.call("app.resume", id ? { project: id } : {});
  const pausePipeline = (id: string) => {
    setAskPause(false);
    void window.nightShift.call("pipeline.pause", { id });
  };
  const resumePipeline = (id: string) => void window.nightShift.call("pipeline.resume", { id });
  // With a project chosen or a pipeline open, Pause all asks first: the pipeline, this project, or everything.
  const canAsk = !!project.id || openCanPause;
  const togglePause = () => (paused ? resume() : herePaused ? resume(project.id!) : canAsk ? setAskPause((v) => !v) : pause());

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

  // Pipelines → Design a pipeline… opens the Assistant (which starts a new conversation, designing).
  useEffect(() => onDesignInAssistant(() => setPalette(true)), []);
  // Pipelines → Copy a pipeline… opens it too (which asks, in a new conversation, for a review of the copy).
  useEffect(() => onAskInAssistant(() => setPalette(true)), []);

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
       <ProjectContext.Provider value={project}>
        <ViewingContext.Provider value={setViewing}>
        <div className="app">
        <TitleBar assistantOpen={palette} onAssistant={() => setPalette((v) => !v)} />
        <div className="shell">
          <nav className="side" aria-label="Sections">
            <label className="project-pick">
              <span className="small dim">Project</span>
              <select
                value={project.id ?? ""}
                data-testid="project-switch"
                onChange={(e) => (e.target.value === "+" ? nav.go("settings", { tab: "projects" }) : project.set(e.target.value || null))}
                title="Show one project everywhere: Home, Work, Pipelines and Spend follow it."
              >
                <option value="">All projects</option>
                {project.projects.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
                <option value="+">{project.projects.length ? "Manage projects…" : "Add a project…"}</option>
              </select>
            </label>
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
            <LimitsMeter />
          </nav>
          <main className="main">
            <header className="top">
              <h1>{section.label}</h1>
              <span className="grow" />
              {error && <span className="bad small">Engine: {error}</span>}
              {!paused &&
                pausedProjects
                  .filter((x) => x.id !== project.id)
                  .map((x) => (
                    <button key={x.id} className="pause on" onClick={() => resume(x.id)} title={`${x.name} is paused: nothing new starts in its pipelines. Click to resume it.`} data-testid={`resume-${x.id}`}>
                      {x.name} paused · Resume
                    </button>
                  ))}
              {!paused &&
                pausedPipelines.map((x) => (
                  <button key={x.id} className="pause on" onClick={() => resumePipeline(x.id)} title={`${x.name} is paused: nothing new starts in it. Click to resume it.`} data-testid={`resume-pipeline-${x.id}`}>
                    {x.name} paused · Resume
                  </button>
                ))}
              <span className="pause-wrap">
                <button
                  className={paused || herePaused ? "pause on" : "pause"}
                  onClick={togglePause}
                  disabled={!status}
                  aria-expanded={canAsk && !paused && !herePaused ? askPause : undefined}
                  title={herePaused && !paused ? `${project.name} is paused: nothing new starts in its pipelines.` : "Pause: no new work starts. Running turns finish."}
                  data-testid="pause"
                >
                  {paused ? "Paused · Resume" : herePaused ? `${project.name} paused · Resume` : "Pause all"}
                </button>
                {askPause && canAsk && !paused && !herePaused && (
                  <div className="pause-ask" role="menu" aria-label="What to pause" data-testid="pause-ask">
                    {openCanPause && (
                      <button role="menuitem" onClick={() => pausePipeline(openPipeline!.id)} data-testid="pause-pipeline-only">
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
                  </div>
                )}
              </span>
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
          </main>
          <Assistant open={palette} onClose={() => setPalette(false)} paused={paused} viewing={viewing} />
        </div>
        </div>
        </ViewingContext.Provider>
       </ProjectContext.Provider>
      </Suggestions.Provider>
    </NavContext.Provider>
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
      has: (pl) => !cur || (!!pl && of.get(pl) === cur.id),
      hasWorker: (w) => !cur || !w?.project || w.project === cur.id,
      of: (pl) => list.find((x) => x.id === (pl ? of.get(pl) : undefined)) ?? null,
      set: (id) => {
        try {
          if (id) localStorage.setItem("ns.project", id);
          else localStorage.removeItem("ns.project");
        } catch {}
        setChosen(id);
      },
    };
  }, [projects.data, pipelines.data, chosen]);
}
