import { useEffect, useState } from "react";
import type { AppStatus } from "../shared/protocol";
import { Flow } from "./Flow";

/**
 * Milestone 1's shell: the navigation for every planned page, and an Overview that proves the
 * IPC round trip (app.status) and push topics (app.heartbeat). Pages fill in from milestone 4 on.
 */

const PAGES = [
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

type PageId = (typeof PAGES)[number]["id"];

function useStatus() {
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [beats, setBeats] = useState(0);
  const refresh = async () => {
    const r = await window.nightShift.call<AppStatus>("app.status");
    if (r.ok) {
      setStatus(r.result);
      setError(null);
    } else setError(r.error.message);
  };
  useEffect(() => {
    void refresh();
    const offs = [
      window.nightShift.on("app.status", (s) => setStatus(s as AppStatus)),
      window.nightShift.on("app.heartbeat", () => setBeats((b) => b + 1)),
      window.nightShift.on("app.ready", () => void refresh()),
    ];
    return () => offs.forEach((off) => off());
  }, []);
  return { status, error, beats };
}

export function App() {
  const [page, setPage] = useState<PageId>("overview");
  const { status, error, beats } = useStatus();
  const paused = status?.paused ?? false;
  const togglePause = () => void window.nightShift.call(paused ? "app.resume" : "app.pause");

  return (
    <div className="shell">
      <nav className="side" aria-label="Pages">
        <div className="brand">Night Shift</div>
        {PAGES.map((p) => (
          <button key={p.id} className={p.id === page ? "nav on" : "nav"} aria-current={p.id === page ? "page" : undefined} onClick={() => setPage(p.id)}>
            {p.label}
          </button>
        ))}
      </nav>
      <main className="main">
        <header className="top">
          <h1>{PAGES.find((p) => p.id === page)!.label}</h1>
          <span className="grow" />
          <button className={paused ? "pause on" : "pause"} onClick={togglePause} disabled={!status} title="Global pause: no new work starts anywhere">
            {paused ? "Paused · Resume" : "Pause all"}
          </button>
        </header>
        {page === "overview" ? (
          <section className="card">
            {error && <p className="bad">Engine error: {error}</p>}
            {!status && !error && <p className="dim">Connecting to the engine…</p>}
            {status && (
              <dl className="kv">
                <dt>Version</dt>
                <dd>{status.version}</dd>
                <dt>Engine</dt>
                <dd>
                  pid {status.pid} · Node {status.node}
                  {status.electron ? ` · Electron ${status.electron}` : ""}
                </dd>
                <dt>Storage</dt>
                <dd>{status.storage.driver === "none" ? <span className="bad">unavailable: {status.storage.error}</span> : `${status.storage.driver} · SQLite ${status.storage.sqlite}`}</dd>
                <dt>Home</dt>
                <dd>{status.home}</dd>
                <dt>Heartbeats</dt>
                <dd data-testid="beats">{beats}</dd>
              </dl>
            )}
          </section>
        ) : page === "flow" ? (
          <Flow />
        ) : (
          <section className="card dim">This page arrives in a later milestone.</section>
        )}
      </main>
    </div>
  );
}
