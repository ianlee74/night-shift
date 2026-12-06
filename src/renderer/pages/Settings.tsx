import { useState } from "react";
import type { AppStatus } from "../../shared/protocol";
import { Err, Field, Tabs, Toggle } from "../components";
import { call, useAction, useCall, useNav } from "../lib";
import { getTheme, setTheme, type Theme } from "../theme";
import { BudgetsTab } from "./settings/Budgets";
import { ConnectorsTab } from "./settings/Connectors";
import { ModelsTab } from "./settings/Models";
import { ModulesTab } from "./settings/Modules";
import { ReachMe } from "./settings/Notifications";
import { ProjectsTab } from "./settings/Projects";
import { ProvidersTab } from "./settings/Providers";
import { WorkersTab } from "./settings/Workers";
import "./settings/settings.css";

/**
 * Settings: connectors, workers, providers, models, budgets, modules and the app itself. Notices
 * that belong to a pipeline step are set in the pipeline's Flow editor; the app-wide ones live in
 * the App tab under "Where to reach me".
 */

const TABS = [
  { id: "connectors", label: "Connectors" },
  { id: "workers", label: "Workers" },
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
  const asked = nav.params.tab === "notifications" ? "app" : nav.params.tab;
  const first = TABS.some((t) => t.id === asked) ? (asked as Tab) : "connectors";
  const [tab, setTab] = useState<Tab>(first);
  // An id from a link applies to the tab it was opened with only.
  const id = tab === first ? nav.params.id : undefined;
  const [addType, setAddType] = useState<string | undefined>(undefined);
  return (
    <div className="stack">
      <Tabs tabs={TABS} value={tab} onChange={(v) => setTab(v as Tab)} />
      {tab === "connectors" && <ConnectorsTab initial={id} add={nav.params.add ?? addType} />}
      {tab === "workers" && <WorkersTab initial={id} />}
      {tab === "providers" && <ProvidersTab initial={id} />}
      {tab === "models" && <ModelsTab />}
      {tab === "budgets" && <BudgetsTab />}
      {tab === "projects" && <ProjectsTab />}
      {tab === "modules" && <ModulesTab />}
      {tab === "app" && <AppTab status={status} onAdd={(t) => (setAddType(t), setTab("connectors"))} />}
    </div>
  );
}

function AppTab({ status, onAdd }: { status: AppStatus | null; onAdd(type: string): void }) {
  const [theme, setT] = useState<Theme>(getTheme());
  const paused = status?.paused ?? false;
  return (
    <div className="stack">
      <ReachMe onAdd={onAdd} />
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

/** How long transcripts of finished work are kept, and the disk they use. */
function Retention() {
  const r = useCall<{ transcriptDays: number; disk: { bytes: number; items: number } }>("retention.get", {}, []);
  const act = useAction();
  const [days, setDays] = useState<string | null>(null);
  const shown = days ?? String(r.data?.transcriptDays ?? "");
  return (
    <section className="card">
      <h2>Data retention</h2>
      <p className="dim">
        Usage, cost and timing records are kept forever. Transcripts of finished work (done, cancelled or failed) are removed after the days below; 0 keeps them.
      </p>
      <div className="row">
        <Field label="Keep transcripts (days)">
          <input type="number" className="mono" min={0} value={shown} onChange={(e) => setDays(e.target.value)} />
        </Field>
        <button
          className="primary"
          disabled={days === null || act.busy}
          onClick={() =>
            void act
              .run(() => call<{ pruned: { removed: number } }>("retention.set", { transcriptDays: Number(days) }), "Saved.")
              .then((x) => (x && (setDays(null), r.reload())))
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
