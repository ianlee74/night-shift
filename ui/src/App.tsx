import { useEffect, useState } from "react";
import { api, NoTokenError, type EventRow, type NeedsYouItem, type OverviewResponse, type Run } from "./api";
import { ago, applyTheme, AppSettingsPage, NeedsYouPage, ProjectSettingsPage, PullRequestsPage, RunControls, usePoll } from "./pages";

type Page = "overview" | "runs" | "needs-you" | "prs" | "project" | "settings";
type Route = { page: Page } | { page: "run"; id: string };

const PAGES: Record<string, Page> = {
  "/runs": "runs",
  "/needs-you": "needs-you",
  "/prs": "prs",
  "/project": "project",
  "/settings": "settings",
};

function parseRoute(): Route {
  const h = location.hash.replace(/^#/, "");
  const m = /^\/runs\/([A-Za-z0-9_.-]+)$/.exec(h);
  if (m) return { page: "run", id: m[1]! };
  return { page: PAGES[h] ?? "overview" };
}

function useRoute(): Route {
  const [route, setRoute] = useState(parseRoute);
  useEffect(() => {
    const on = () => setRoute(parseRoute());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

const JOB_NAMES: Record<string, string> = {
  triage: "Triage",
  implementation: "Implementation",
  pull_requests: "Pull requests",
};

export function App() {
  const route = useRoute();
  const ov = usePoll<OverviewResponse>("/api/overview", 15_000);
  const ny = usePoll<{ items: NeedsYouItem[] }>("/api/needs-you", 30_000);
  const theme = usePoll<{ display: { theme: string } }>("/api/settings/app", 120_000);
  useEffect(() => {
    if (theme.data) applyTheme(theme.data.display.theme);
  }, [theme.data]);

  if (ov.error instanceof NoTokenError) return <NoToken />;

  // Needs-you items on this machine plus tickets labelled for a person on GitHub.
  const needsYou = ny.data?.items.length ?? ov.data?.overview?.projects.reduce((n, p) => n + p.needsYou, 0) ?? 0;
  const cur = (p: string) => (route.page === p || (p === "runs" && route.page === "run") ? "page" : undefined);
  return (
    <div className="shell">
      <nav className="nav" aria-label="Main">
        <div className="brand">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 3" />
          </svg>
          <span>Night Shift</span>
        </div>
        <div className="navlinks">
          <a href="#/" aria-current={cur("overview")}>Overview</a>
          <a href="#/needs-you" aria-current={cur("needs-you")}>
            Needs you {needsYou > 0 && <b className="pill warn">{needsYou}</b>}
          </a>
          <a href="#/prs" aria-current={cur("prs")}>Pull requests</a>
          <a href="#/runs" aria-current={cur("runs")}>Run history</a>
          <a href="#/project" aria-current={cur("project")}>Project settings</a>
          <a href="#/settings" aria-current={cur("settings")}>App settings</a>
        </div>
        <div className="daemon">
          <div className="row">
            <span className={`dot ${ov.error ? "bad" : "good"}`} />
            <b>{ov.error ? "Daemon unreachable" : "Daemon running"}</b>
          </div>
          {ov.data && <div>{ov.data.instance}</div>}
          {ov.data?.overview && <div>Refreshed {ago(ov.data.overview.refreshedAt)}</div>}
        </div>
      </nav>
      <main className="main">
        {route.page === "overview" && <OverviewPage data={ov.data} error={ov.error} />}
        {route.page === "runs" && <RunsPage />}
        {route.page === "run" && <RunPage id={route.id} />}
        {route.page === "needs-you" && <NeedsYouPage />}
        {route.page === "prs" && <PullRequestsPage />}
        {route.page === "project" && <ProjectSettingsPage />}
        {route.page === "settings" && <AppSettingsPage />}
      </main>
    </div>
  );
}

function NoToken() {
  return (
    <main className="main narrow">
      <h1>Night Shift</h1>
      <p className="muted">
        This page needs the install token for this machine. Run <code>ns open</code> in a terminal and open the
        address it prints.
      </p>
    </main>
  );
}

function OverviewPage({ data, error }: { data: OverviewResponse | null; error: Error | null }) {
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try {
      await api("/api/overview/refresh", "POST");
    } finally {
      setRefreshing(false);
    }
  };
  return (
    <>
      <header className="pagehead">
        <div>
          <h1>Overview</h1>
          <p className="muted">
            Jobs write to GitHub only for projects with automation on (Project settings). Pausing affects this machine only.
          </p>
        </div>
        <button type="button" className="btn" onClick={refresh} disabled={refreshing}>
          {refreshing ? "Refreshing…" : "Refresh now"}
        </button>
      </header>
      {error && <p className="banner bad">Can't reach the daemon: {error.message}</p>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data?.overview?.error && <p className="banner bad">GitHub: {data.overview.error}</p>}
      {data && !data.overview && <p className="muted">Counting work on GitHub…</p>}
      {data?.overview && data.overview.projects.length === 0 && (
        <p className="banner">
          No projects on this machine yet. Add one with <code>ns add-project --repo owner/name --checkout path</code>.
        </p>
      )}
      {data?.overview?.projects.map((p) => (
        <section key={p.repo} className="project">
          <div className="projecthead">
            <h2>{p.name}</h2>
            <span className="muted small">{p.repos.map((r) => r.short).join(" · ") || p.repo}</span>
            {!p.enabledHere && <span className="pill">off on this machine</span>}
          </div>
          {p.error ? (
            <p className="banner bad">{p.error}</p>
          ) : (
            <>
              {p.needsYou > 0 && (
                <p className="banner warn">
                  {p.needsYou} {p.needsYou === 1 ? "item needs" : "items need"} you.
                </p>
              )}
              <div className="cards">
                {p.jobs.map((j) => {
                  const state = !j.enabledForEveryone ? "Off for everyone" : j.pausedHere ? "Paused here" : "On";
                  return (
                    <article key={j.job} className="card">
                      <div className="cardhead">
                        <h3>{JOB_NAMES[j.job]}</h3>
                        <span className={`pill ${state === "On" ? "good" : ""}`}>{state}</span>
                      </div>
                      <div className="stat">
                        <span className="num">{j.waiting}</span>
                        <span className="muted">{j.waitingLabel}</span>
                      </div>
                      {j.job !== "pull_requests" && (
                        <div className="stat small">
                          <span className="num">{j.inProgress}</span>
                          <span className="muted">{j.inProgressLabel}</span>
                        </div>
                      )}
                      {j.cap !== null && <div className="muted small">Cap {j.cap} per instance</div>}
                    </article>
                  );
                })}
              </div>
              <p className="muted small">Config: {p.configSource}</p>
            </>
          )}
        </section>
      ))}
      {data && (
        <div className="twocol">
          <section>
            <h2>Active runs</h2>
            {data.activeRuns.length === 0 ? <p className="muted">None.</p> : <RunTable runs={data.activeRuns} />}
          </section>
          <section>
            <h2>Recent activity</h2>
            <Events events={data.recentEvents} />
          </section>
        </div>
      )}
    </>
  );
}

function Events({ events }: { events: EventRow[] }) {
  if (events.length === 0) return <p className="muted">Nothing yet.</p>;
  return (
    <ul className="events">
      {events.map((e) => (
        <li key={e.id}>
          <span className="muted small">{ago(e.at)}</span> <span>{e.message}</span>
        </li>
      ))}
    </ul>
  );
}

function RunTable({ runs }: { runs: Run[] }) {
  return (
    <div className="tablewrap">
      <table>
        <thead>
          <tr>
            <th>Run</th>
            <th>Job</th>
            <th>Ticket / PR</th>
            <th>Status</th>
            <th>Outcome</th>
            <th>Started</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.id}>
              <td>
                <a href={`#/runs/${r.id}`} className="mono">{r.id}</a>
              </td>
              <td>{r.job}</td>
              <td>{r.ticket ?? r.pr ?? ""}</td>
              <td>
                <span className={`pill ${statusClass(r.status)}`}>{r.status}</span>
              </td>
              <td className="muted">{r.outcome ?? ""}</td>
              <td className="muted">{ago(r.started_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function statusClass(s: string) {
  if (s === "finished") return "good";
  if (s === "failed" || s === "interrupted") return "bad";
  if (s === "waiting") return "warn";
  return "";
}

function RunsPage() {
  const [q, setQ] = useState("");
  const [job, setJob] = useState("");
  const [status, setStatus] = useState("");
  const params = new URLSearchParams({ limit: "100" });
  if (q) params.set("q", q);
  if (job) params.set("job", job);
  if (status) params.set("status", status);
  const runs = usePoll<{ rows: Run[]; total: number }>(`/api/runs?${params}`, 15_000);
  return (
    <>
      <header className="pagehead">
        <div>
          <h1>Run history</h1>
          <p className="muted">Every run on this machine, finished ones included. Records are never deleted.</p>
        </div>
      </header>
      <div className="filters">
        <label>
          Search
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ticket, PR, run id or outcome" />
        </label>
        <label>
          Job
          <select value={job} onChange={(e) => setJob(e.target.value)}>
            <option value="">All</option>
            {["triage", "implement", "resolve", "merge", "release-note"].map((j) => (
              <option key={j}>{j}</option>
            ))}
          </select>
        </label>
        <label>
          Status
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option>
            {["queued", "running", "waiting", "finished", "failed", "stopped", "interrupted"].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      </div>
      {runs.error && <p className="banner bad">{runs.error.message}</p>}
      {runs.data && (
        <>
          <p className="muted small">
            {runs.data.total} {runs.data.total === 1 ? "run" : "runs"}
          </p>
          {runs.data.rows.length === 0 ? (
            <p className="muted">No runs yet. They appear here once a project has automation on.</p>
          ) : (
            <RunTable runs={runs.data.rows} />
          )}
        </>
      )}
    </>
  );
}

function RunPage({ id }: { id: string }) {
  const r = usePoll<{ run: Run; events: EventRow[] }>(`/api/runs/${encodeURIComponent(id)}`, 15_000);
  return (
    <>
      <p>
        <a href="#/runs">← Run history</a>
      </p>
      {r.error && <p className="banner bad">{r.error.message}</p>}
      {r.data && (
        <>
          <header className="pagehead">
            <div>
              <h1 className="mono">{r.data.run.id}</h1>
              <p className="muted">
                {r.data.run.job} · {r.data.run.ticket ?? r.data.run.pr} · {r.data.run.instance}
              </p>
            </div>
            <span className={`pill ${statusClass(r.data.run.status)}`}>{r.data.run.status}</span>
          </header>
          <dl className="facts">
            <dt>Started</dt>
            <dd>{new Date(r.data.run.started_at).toLocaleString()}</dd>
            <dt>Ended</dt>
            <dd>{r.data.run.ended_at ? new Date(r.data.run.ended_at).toLocaleString() : "—"}</dd>
            <dt>Turns</dt>
            <dd>{r.data.run.turns}</dd>
            <dt>Branch</dt>
            <dd className="mono">{r.data.run.branch ?? "—"}</dd>
            <dt>Outcome</dt>
            <dd>{r.data.run.outcome ?? "—"}</dd>
            {r.data.run.parent_run_id && (
              <>
                <dt>Continues</dt>
                <dd>
                  <a href={`#/runs/${r.data.run.parent_run_id}`} className="mono">{r.data.run.parent_run_id}</a>
                </dd>
              </>
            )}
          </dl>
          <RunControls id={r.data.run.id} status={r.data.run.status} />
          <h2>Timeline</h2>
          <Events events={r.data.events} />
        </>
      )}
    </>
  );
}
