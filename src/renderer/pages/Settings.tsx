import { useEffect, useState } from "react";
import { SETTINGS_TABS } from "../../shared/nav";
import type { AppStatus } from "../../shared/protocol";
import type { CheckResult, UpdateNowResult } from "../../shared/update";
import { ConfirmDialog, Err, Field, StatusText, Tabs, Toggle } from "../components";
import { call, useAction, useCall, useNav } from "../lib";
import { getTheme, setTheme, type Theme } from "../theme";
import { AiTab } from "./settings/Ai";
import { BudgetsTab } from "./settings/Budgets";
import { ConnectorsTab } from "./settings/Connectors";
import { ModulesTab } from "./settings/Modules";
import { OwnerCard } from "./settings/Owner";
import { PluginsTab } from "./settings/Plugins";
import { daysOf, retentionLosses, type Days } from "./settings/retention";
import { confirmLeave, leaving, useUnsaved } from "../unsaved";
import "./settings/settings.css";

/**
 * Settings: the generic things pipelines use (connectors, AI accounts and models, budgets,
 * modules, plugins) and the app itself (you, theme, starting, pause, steps at once, worktree folder, retention). Everything about one
 * pipeline is on its canvas.
 */

const TABS = SETTINGS_TABS;
type Tab = (typeof TABS)[number]["id"];

export function Settings({ status }: { status: AppStatus | null }) {
  const nav = useNav();
  // Old links to the Notifications tab land where its settings moved to.
  // The AI Providers and Models tabs became the AI tab's Accounts & models and Per job views.
  const old = nav.params.tab;
  const asked = old === "notifications" || old === "owner" ? "app" : old === "providers" || old === "models" ? "ai" : old;
  const view = old === "providers" ? "accounts" : old === "models" ? "jobs" : nav.params.view;
  const first = TABS.some((t) => t.id === asked) ? (asked as Tab) : "connectors";
  const [tab, setTab] = useState<Tab>(first);
  // Projects has its own page now; old links to its Settings tab go there.
  useEffect(() => {
    if (old === "projects") nav.go("projects", { ...(nav.params.id ? { id: nav.params.id } : {}), tab: "settings" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // An id from a link applies to the tab it was opened with only.
  const id = tab === first ? nav.params.id : undefined;
  return (
    <div className="stack">
      <Tabs tabs={TABS} value={tab} onChange={(v) => leaving(() => setTab(v as Tab))} label="Settings" />
      {tab === "connectors" && <ConnectorsTab initial={id} add={nav.params.add} />}
      {tab === "ai" && <AiTab view={tab === first ? view : undefined} initial={id} />}
      {tab === "budgets" && <BudgetsTab />}
      {tab === "modules" && <ModulesTab />}
      {tab === "plugins" && <PluginsTab />}
      {tab === "app" && <AppTab status={status} />}
    </div>
  );
}

function AppTab({ status }: { status: AppStatus | null }) {
  const [theme, setT] = useState<Theme>(getTheme());
  const paused = status?.paused ?? false;
  const pausing = useAction();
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
      <Running status={status} />
      <section className="card">
        <h2>Global pause</h2>
        <p className="dim">While paused, no new work starts anywhere. Running turns finish.</p>
        <button className={paused ? "pause on" : "pause"} disabled={!status || pausing.busy} onClick={() => void pausing.run(() => call(paused ? "app.resume" : "app.pause"))}>
          {paused ? "Resume all" : "Pause all work"}
        </button>
        <Err error={pausing.error} />
      </section>
      <Limits />
      <WorktreeFolder />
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
          <UpdateNow />
        </section>
      )}
    </div>
  );
}

/** About's Update now: checks the feed and, when a newer version is found, updates to it straight away. */
function UpdateNow() {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; error?: boolean } | null>(null);
  const run = async () => {
    // Updating restarts the app.
    if (!window.nightShift.unsaved && !(await confirmLeave())) return;
    setBusy(true);
    setSaid(null);
    let r: UpdateNowResult | null | undefined;
    try {
      r = await window.nightShift.update?.("update-now");
    } catch (e) {
      r = { result: "error", message: String((e as Error)?.message ?? e) };
    }
    setBusy(false);
    if (r?.result === "up-to-date") setSaid({ text: "Night Shift is up to date." });
    else if (r?.result === "updating") setSaid({ text: `Updating to version ${r.version}. Night Shift restarts when it's installed.` });
    else if (r?.result === "cancelled") setSaid({ text: `Version ${r.version} wasn't installed. Press Update Now in the title bar when you're ready.` });
    else if (r?.result === "available") setSaid({ text: `Version ${r.version} is available. Press Update Now in the title bar to install it.` });
    else if (r?.result === "error") setSaid({ text: `Couldn't update: ${r.message}`, error: true });
    else setSaid({ text: "Updates work only in the installed app." });
  };
  return (
    <div className="row" style={{ marginTop: 8 }}>
      <button disabled={busy} onClick={() => void run()} data-testid="update-now-settings">
        {busy ? "Checking…" : "Update now"}
      </button>
      {said ? (
        <span className={said.error ? "bad small" : "dim small"} data-testid="update-now-result">
          {said.text}
        </span>
      ) : (
        <span className="dim small">Checks for a newer version and, if there is one, installs it and restarts Night Shift.</span>
      )}
    </div>
  );
}

/** Starting when you sign in to the PC, and updating itself. */
function Running({ status }: { status: AppStatus | null }) {
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<{ text: string; error?: boolean } | null>(null);
  const check = async () => {
    setChecking(true);
    setChecked(null);
    let r: CheckResult | null | undefined;
    try {
      r = await window.nightShift.update?.("check");
    } catch (e) {
      r = { result: "error", message: String((e as Error)?.message ?? e) };
    }
    setChecking(false);
    if (r?.result === "up-to-date") setChecked({ text: "Night Shift is up to date." });
    else if (r?.result === "available") setChecked({ text: `Version ${r.version} is available. Press Update Now in the title bar to install it.` });
    else if (r?.result === "error") setChecked({ text: `Couldn't check for updates: ${r.message}`, error: true });
    else setChecked({ text: "Updates work only in the installed app." });
  };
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
            onChange={(on) => void act.attempt(() => call<{ on: boolean }>("desktop.set-login-item", { on })).then((r) => void (r.ok && login.reload()))}
            label="Start Night Shift when I sign in to this PC"
          />
          <div className="dim small">{login.data && !login.data.available ? (login.data.why ?? "Not available here.") : "It starts minimized. Nothing runs until a pipeline is started."}</div>
        </div>
        <div>
          <Toggle
            on={update.data?.auto ?? false}
            disabled={!update.data || act.busy}
            onChange={(auto) => void act.attempt(() => call<{ auto: boolean }>("update.set", { auto })).then((r) => r.ok && update.setData(r.value))}
            label="Update automatically"
          />
          <div className="dim small">Downloads in the background and installs when nothing is running. Off: Night Shift still checks, and Update Now in the title bar installs when you choose.</div>
          <div className="row" style={{ marginTop: 8 }}>
            {status && <span className="dim">Version {status.version}</span>}
            <button disabled={checking} onClick={() => void check()} data-testid="update-check">
              {checking ? "Checking…" : "Check for updates"}
            </button>
            {checked && (
              <span className={checked.error ? "bad small" : "dim small"} data-testid="update-check-result">
                {checked.text}
              </span>
            )}
          </div>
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
  useUnsaved("limits", cap !== null, "how many steps run at once");
  const save = async () => {
    const x = await act.attempt(() => call("limits.set", { machineCap: Number(cap) }), "Saved.");
    if (!x.ok) return;
    setCap(null);
    void r.reload();
  };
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
          onClick={() => void save()}
          data-testid="machine-cap-save"
        >
          Save
        </button>
      </div>
      <Err error={act.error ?? r.error} />
      <StatusText text={act.done} />
    </section>
  );
}

/** The app's default worktree folder: projects left on the default make their worktrees in it. */
function WorktreeFolder() {
  const r = useCall<{ folder: string | null; dataFolder: string }>("worktrees.get", {}, ["config.changed"]);
  const act = useAction();
  const [folder, setFolder] = useState<string | null>(null);
  useUnsaved("worktree-folder", folder !== null, "the default worktree folder");
  const save = async () => {
    const x = await act.attempt(() => call("worktrees.set", { folder }), "Saved.");
    if (!x.ok) return;
    setFolder(null);
    void r.reload();
  };
  return (
    <section className="card" data-testid="worktree-folder">
      <h2>Worktrees</h2>
      <p className="dim">
        Where git worktrees go for projects that leave <b>Where they're made</b> on the app's default (Projects → Settings → Worktrees). Each project gets its own folder inside it. Empty: Night Shift's
        data folder. Worktrees already made stay where they are.
      </p>
      <div className="row">
        <Field label="Default worktree folder">
          <input
            className="mono"
            value={folder ?? r.data?.folder ?? ""}
            placeholder={r.data?.dataFolder ?? "e.g. D:\\worktrees"}
            onChange={(e) => setFolder(e.target.value)}
            data-testid="worktree-folder-input"
          />
        </Field>
        <button
          className="primary"
          disabled={folder === null || act.busy}
          onClick={() => void save()}
          data-testid="worktree-folder-save"
        >
          Save
        </button>
      </div>
      <Err error={act.error ?? r.error} />
      <StatusText text={act.done} />
    </section>
  );
}

/** How long transcripts and full logs of finished work are kept, and the disk transcripts use. */
function Retention() {
  const r = useCall<{ transcriptDays: number; logDays: number; projectLogDays: number; disk: { bytes: number; items: number } }>("retention.get", {}, []);
  const act = useAction();
  const [days, setDays] = useState<string | null>(null);
  const [logs, setLogs] = useState<string | null>(null);
  const [plog, setPlog] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const typed = { transcriptDays: days, logDays: logs, projectLogDays: plog };
  const edits = (Object.entries(typed) as [keyof Days, string | null][]).filter(([, v]) => v !== null) as [keyof Days, string][];
  const bad = edits.some(([, v]) => daysOf(v) === null);
  const next: Partial<Days> = Object.fromEntries(edits.map(([k, v]) => [k, daysOf(v) ?? undefined]));
  const losses = r.data ? retentionLosses(r.data, next) : [];
  useUnsaved("retention", edits.length > 0, "the data retention days");
  const save = async () => {
    const x = await act.attempt(() => call("retention.set", next), "Saved.");
    if (!x.ok) return;
    setAsking(false);
    setDays(null);
    setLogs(null);
    setPlog(null);
    void r.reload();
  };
  return (
    <section className="card" data-testid="retention">
      <h2>Data retention</h2>
      <p className="dim">
        Each item's path through its pipeline, and its cost and timing, are kept forever. Transcripts of finished work, and the full step and AI logs, are removed after the days below; 0 keeps
        them. The project log keeps its entries forever unless you set days here.
      </p>
      <div className="row">
        <Field label="Keep transcripts (days)">
          <input type="number" className="mono" min={0} value={days ?? String(r.data?.transcriptDays ?? "")} onChange={(e) => setDays(e.target.value)} />
        </Field>
        <Field label="Keep full logs (days)">
          <input type="number" className="mono" min={0} value={logs ?? String(r.data?.logDays ?? "")} onChange={(e) => setLogs(e.target.value)} data-testid="log-days" />
        </Field>
        <Field label="Keep project log (days)">
          <input type="number" className="mono" min={0} value={plog ?? String(r.data?.projectLogDays ?? "")} onChange={(e) => setPlog(e.target.value)} data-testid="project-log-days" />
        </Field>
        <button
          className="primary"
          disabled={!edits.length || bad || !r.data || act.busy}
          onClick={() => (losses.length ? setAsking(true) : void save())}
          data-testid="retention-save"
        >
          {losses.length ? "Save…" : "Save"}
        </button>
        {r.data && (
          <span className="dim small">
            Transcripts use {mb(r.data.disk.bytes)} for {r.data.disk.items} item(s).
          </span>
        )}
      </div>
      {bad && <p className="bad small">Give a whole number of days; 0 keeps them forever.</p>}
      {asking && (
        <ConfirmDialog title="Delete older logs now?" confirm="Save and delete" busy={act.busy} error={act.error} onConfirm={() => void save()} onClose={() => setAsking(false)} testId="retention-confirm">
          <p>Saving this deletes, at once and for good:</p>
          <ul>
            {losses.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </ConfirmDialog>
      )}
      <Err error={act.error ?? r.error} />
      <StatusText text={act.done} />
    </section>
  );
}
