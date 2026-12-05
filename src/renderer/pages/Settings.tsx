import { useState } from "react";
import type { AppStatus } from "../../shared/protocol";
import { Tabs } from "../components";
import { useNav } from "../lib";
import { getTheme, setTheme, type Theme } from "../theme";
import { BudgetsTab } from "./settings/Budgets";
import { ConnectorsTab } from "./settings/Connectors";
import { ModelsTab } from "./settings/Models";
import { ModulesTab } from "./settings/Modules";
import { NotificationsTab } from "./settings/Notifications";
import { ProvidersTab } from "./settings/Providers";
import { WorkersTab } from "./settings/Workers";

/** Settings: connectors, workers, providers, models, notifications, modules and the app itself. */

const TABS = [
  { id: "connectors", label: "Connectors" },
  { id: "workers", label: "Workers" },
  { id: "providers", label: "Providers" },
  { id: "models", label: "Models" },
  { id: "budgets", label: "Budgets" },
  { id: "notifications", label: "Notifications" },
  { id: "modules", label: "Modules" },
  { id: "app", label: "App" },
] as const;
type Tab = (typeof TABS)[number]["id"];

export function Settings({ status }: { status: AppStatus | null }) {
  const nav = useNav();
  const first = TABS.some((t) => t.id === nav.params.tab) ? (nav.params.tab as Tab) : "connectors";
  const [tab, setTab] = useState<Tab>(first);
  // An id from a link applies to the tab it was opened with only.
  const id = tab === first ? nav.params.id : undefined;
  const [addType, setAddType] = useState<string | undefined>(undefined);
  return (
    <div className="stack">
      <Tabs tabs={TABS} value={tab} onChange={(v) => setTab(v as Tab)} />
      {tab === "connectors" && <ConnectorsTab initial={id} add={addType} />}
      {tab === "workers" && <WorkersTab initial={id} />}
      {tab === "providers" && <ProvidersTab initial={id} />}
      {tab === "models" && <ModelsTab />}
      {tab === "budgets" && <BudgetsTab />}
      {tab === "notifications" && <NotificationsTab onAdd={(t) => (setAddType(t), setTab("connectors"))} />}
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
      <section className="card">
        <h2>Theme</h2>
        <div className="row" role="radiogroup" aria-label="Theme">
          {(
            [
              ["system", "Follow Windows"],
              ["light", "Light"],
              ["dark", "Dark"],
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
      <section className="card">
        <h2>Global pause</h2>
        <p className="dim">While paused, no new work starts anywhere. Running turns finish.</p>
        <button className={paused ? "pause on" : "pause"} disabled={!status} onClick={() => void window.nightShift.call(paused ? "app.resume" : "app.pause")}>
          {paused ? "Resume all" : "Pause all work"}
        </button>
      </section>
      {status && (
        <section className="card">
          <h2>About</h2>
          <table className="list">
            <tbody>
              <tr>
                <td>Version</td>
                <td>{status.version}</td>
              </tr>
              <tr>
                <td>Data folder</td>
                <td className="mono">{status.home}</td>
              </tr>
              <tr>
                <td>Storage</td>
                <td>{status.storage.driver === "node:sqlite" ? `SQLite ${status.storage.sqlite}` : `unavailable: ${status.storage.error}`}</td>
              </tr>
              <tr>
                <td>Runtime</td>
                <td>
                  Node {status.node}
                  {status.electron ? ` · Electron ${status.electron}` : ""}
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
