import { useEffect, useState } from "react";
import { call, useNav } from "../../lib";
import "./home.css";

interface ProgramRow {
  id: string;
  title: string;
  found: boolean;
  version?: string;
  installUrl: string;
  installSteps: string[];
}

/** Whether Claude Code and Codex are installed here. Both are optional; Night Shift never installs them. */
function Programs() {
  const [rows, setRows] = useState<ProgramRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const check = async (fresh: boolean) => {
    setBusy(true);
    try {
      setRows(await call<ProgramRow[]>("programs.check", { fresh }));
    } catch {
      setRows([]);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void check(false);
  }, []);
  return (
    <div className="home-programs" data-testid="first-run-programs">
      <h3>AI programs on this computer</h3>
      <p className="dim small">Both are optional: you can use Night Shift with an API key alone. Agent runs on the Anthropic API need Claude Code.</p>
      <ul>
        {(rows ?? []).map((r) => (
          <li key={r.id} data-testid={`first-run-program-${r.id}`}>
            <b>{r.title}</b>
            {r.found ? (
              <span className="home-program-ok">✓ {r.version || "installed"}</span>
            ) : (
              <span className="dim small">
                Not installed. {r.installSteps.join(" ")}{" "}
                <a href={r.installUrl} target="_blank" rel="noreferrer">
                  Install instructions
                </a>
              </span>
            )}
          </li>
        ))}
      </ul>
      <button onClick={() => void check(true)} disabled={busy} data-testid="first-run-check-again">
        {busy ? "Checking…" : "Check again"}
      </button>
    </div>
  );
}

/**
 * First run: shown on Home while there is no provider and no pipeline. Three steps, each a link to
 * the place that does it. Nothing here is sample data, and nothing runs until a pipeline is started.
 */
export function FirstRun() {
  const nav = useNav();
  return (
    <div className="home-first" data-testid="first-run">
      <h2>Three things before the first shift</h2>
      <p className="dim">About ten minutes. Nothing runs on its own until you press Start on a pipeline.</p>
      <Programs />
      <ol className="home-steps">
        <li>
          <span className="home-step-n mono" aria-hidden="true">
            1
          </span>
          <div className="home-step-text">
            <b>Choose an AI provider</b>
            <span className="dim small">Who does the thinking. Pipeline steps never call an AI themselves: Night Shift does it through the provider you pick, and records every call and its cost.</span>
          </div>
          <button className="primary" onClick={() => nav.go("settings", { tab: "ai", view: "accounts" })} data-testid="first-run-provider">
            Set up a provider
          </button>
        </li>
        <li>
          <span className="home-step-n mono" aria-hidden="true">
            2
          </span>
          <div className="home-step-text">
            <b>Connect where work comes from</b>
            <span className="dim small">Slack, GitHub, a folder, a mailbox… Each one has a guided setup.</span>
          </div>
          <button onClick={() => nav.go("settings", { tab: "connectors" })} data-testid="first-run-connector">
            Add a connector
          </button>
        </li>
        <li>
          <span className="home-step-n mono" aria-hidden="true">
            3
          </span>
          <div className="home-step-text">
            <b>Make your first pipeline</b>
            <span className="dim small">Start from an example, or describe what you want and design one. New pipelines always arrive Stopped.</span>
          </div>
          <button onClick={() => nav.go("pipelines", { new: "1" })} data-testid="first-run-pipeline">
            Start from an example or design one
          </button>
        </li>
      </ol>
    </div>
  );
}
