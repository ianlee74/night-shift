import { useState } from "react";
import type { AppStatus } from "../../shared/protocol";
import { Err, Field, Tabs, Toggle } from "../components";
import { call, useAction, useCall, useNav } from "../lib";
import { getTheme, setTheme, type Theme } from "../theme";
import { BudgetsTab } from "./settings/Budgets";
import { ConnectorsTab } from "./settings/Connectors";
import { ModelsTab } from "./settings/Models";
import { ModulesTab } from "./settings/Modules";
import { OwnerCard } from "./settings/Owner";
import { ProjectsTab } from "./settings/Projects";
import { ProvidersTab } from "./settings/Providers";
import "./settings/settings.css";

/**
 * Settings: the generic things pipelines use (connectors, providers, models, budgets, projects,
 * modules) and the app itself (you, theme, starting, pause, steps at once, retention). Everything about one
 * pipeline is on its canvas.
 */

const TABS = [
  { id: "connectors", label: "Connectors" },
  { id: "providers", label: "Providers" },
  { id: "models", label: "Models" },
  { id: "budgets", label: "Budgets" },
  { id: "projects", label: "Projects" },
  { id: "modules", label: "Modules" },
  { id: "app", label: "App" },
] as const;
type Tab = (typeof TABS)[number]["id"];

export function Settings({ status }: { status: AppStatus | null }) {
  const nav = useNav();
  // Old links to the Notifications tab land where its settings moved to.
  const asked = nav.params.tab === "notifications" || nav.params.tab === "owner" ? "app" : nav.params.tab;
  const first = TABS.some((t) => t.id === asked) ? (asked as Tab) : "connectors";
  const [tab, setTab] = useState<Tab>(first);
  // An id from a link applies to the tab it was opened with only.
  const id = tab === first ? nav.params.id : undefined;
  return (
    <div className="stack">
      <Tabs tabs={TABS} value={tab} onChange={(v) => setTab(v as Tab)} />
      {tab === "connectors" && <ConnectorsTab initial={id} add={nav.params.add} />}
      {tab === "providers" && <ProvidersTab initial={id} />}
      {tab === "models" && <ModelsTab />}
      {tab === "budgets" && <BudgetsTab />}
      {tab === "projects" && <ProjectsTab />}
      {tab === "modules" && <ModulesTab />}
      {tab === "app" && <AppTab status={status} />}
    </div>
  );
}

function AppTab({ status }: { status: AppStatus | null }) {
  const [theme, setT] = useState<Theme>(getTheme());
  const paused = status?.paused ?? false;
  return (
    <div className="stack">
      <OwnerCard />
      <section className="card">
        <h2>Theme</h2>
        <div className="row" role="radiogroup" aria-label="Theme">
          {(
            [
              ["dark", "Dark"],
              ["light", "Light"],
              ["system", "Follow Windows"],
            ] as const
          ).map(([v, label]) => (
            <label key={v} className="toggle">
              <input
                type="radio"
                name="theme"
                checked={theme === v}
                onChange={() => {
                  setTheme(v);
                  setT(v);
                }}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </section>
      <Running />
      <section className="card">
        <h2>Global pause</h2>
        <p className="dim">While paused, no new work starts anywhere. Running turns finish.</p>
        <button className={paused ? "pause on" : "pause"} disabled={!status} onClick={() => void window.nightShift.call(paused ? "app.resume" : "app.pause")}>
          {paused ? "Resume all" : "Pause all work"}
        </button>
      </section>
      <Limits />
      <Retention />
      {status && (
        <section className="card">
          <h2>About</h2>
          <dl className="set-kv" data-testid="about">
            <dt>Version</dt>
            <dd className="mono">{status.version}</dd>
            <dt>Data folder</dt>
            <dd className="mono">{status.home}</dd>
            <dt>Storage</dt>
            <dd className="mono">{status.storage.driver === "node:sqlite" ? `SQLite ${status.storage.sqlite}` : `unavailable: ${status.storage.error}`}</dd>
            <dt>Runtime</dt>
            <dd className="mono">
              Node {status.node}
              {status.electron ? ` · Electron ${status.electron}` : ""}
            </dd>
          </dl>
        </section>
      )}
    </div>
  );
}

/** Starting when you sign in to the PC, and updating itself. */
function Running() {
  const login = useCall<{ on: boolean; available: boolean; why?: string }>("desktop.login-item", {}, ["app.ready"]);
  const update = useCall<{ auto: boolean }>("update.settings", {}, ["app.ready"]);
  const act = useAction();
  return (
    <section className="card" data-testid="app-running">
      <h2>Starting and updates</h2>
      <div className="stack">
        <div>
          <Toggle
            on={login.data?.on ?? false}
            disabled={!login.data?.available || act.busy}
            onChange={(on) => void act.run(() => call<{ on: boolean }>("desktop.set-login-item", { on })).then((r) => r && login.reload())}
            label="Start Night Shift when I sign in to this PC"
          />
          <div className="dim small">{login.data && !login.data.available ? (login.data.why ?? "Not available here.") : "It starts minimized. Nothing runs until a pipeline is started."}</div>
        </div>
        <div>
          <Toggle
            on={update.data?.auto ?? true}
            disabled={!update.data || act.busy}
            onChange={(auto) => void act.run(() => call<{ auto: boolean }>("update.set", { auto })).then((r) => r && update.setData(r))}
            label="Update automatically"
          />
          <div className="dim small">Downloads in the background and installs when nothing is running.</div>
        </div>
      </div>
      <Err error={act.error ?? login.error ?? update.error} />
    </section>
  );
}

const mb = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** How many steps run at once on this PC, across all pipelines. */
function Limits() {
  const r = useCall<{ machineCap: number }>("limits.get", {}, ["config.changed"]);
  const act = useAction();
  const [cap, setCap] = useState<string | null>(null);
  return (
    <section className="card" data-testid="limits">
      <h2>Steps at once</h2>
      <p className="dim">The most steps that run at the same time, across all pipelines. More finishes sooner but uses more of this PC (and more AI at once). Running steps finish; the rest wait for a free slot.</p>
      <div className="row">
        <Field label="Steps at once">
          <input type="number" className="mono" min={1} max={32} value={cap ?? String(r.data?.machineCap ?? "")} onChange={(e) => setCap(e.target.value)} data-testid="machine-cap" />
        </Field>
        <button
          className="primary"
          disabled={cap === null || act.busy}
          onClick={() => void act.run(() => call("limits.set", { machineCap: Number(cap) }), "Saved.").then((x) => x && (setCap(null), r.reload()))}
          data-testid="machine-cap-save"
        >
          Save
        </button>
      </div>
      <Err error={act.error ?? r.error} />
      {act.done && <p className="ok-text small">{act.done}</p>}
    </section>
  );
}

/** How long transcripts and full logs of finished work are kept, and the disk transcripts use. */
function Retention() {
  const r = useCall<{ transcriptDays: number; logDays: number; disk: { bytes: number; items: number } }>("retention.get", {}, []);
  const act = useAction();
  const [days, setDays] = useState<string | null>(null);
  const [logs, setLogs] = useState<string | null>(null);
  return (
    <section className="card" data-testid="retention">
      <h2>Data retention</h2>
      <p className="dim">
        Each item's path through its pipeline, and its cost and timing, are kept forever. Transcripts of finished work, and the full step and AI logs, are removed after the days below; 0 keeps
        them.
      </p>
      <div className="row">
        <Field label="Keep transcripts (days)">
          <input type="number" className="mono" min={0} value={days ?? String(r.data?.transcriptDays ?? "")} onChange={(e) => setDays(e.target.value)} />
        </Field>
        <Field label="Keep full logs (days)">
          <input type="number" className="mono" min={0} value={logs ?? String(r.data?.logDays ?? "")} onChange={(e) => setLogs(e.target.value)} data-testid="log-days" />
        </Field>
        <button
          className="primary"
          disabled={(days === null && logs === null) || act.busy}
          onClick={() =>
            void act
              .run(
                () =>
                  call("retention.set", {
                    ...(days !== null ? { transcriptDays: Number(days) } : {}),
                    ...(logs !== null ? { logDays: Number(logs) } : {}),
                  }),
                "Saved.",
              )
              .then((x) => x && (setDays(null), setLogs(null), r.reload()))
          }
        >
          Save
        </button>
        {r.data && (
          <span className="dim small">
            Transcripts use {mb(r.data.disk.bytes)} for {r.data.disk.items} item(s).
          </span>
        )}
      </div>
      <Err error={act.error ?? r.error} />
      {act.done && <p className="ok-text small">{act.done}</p>}
    </section>
  );
}
