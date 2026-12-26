import { useEffect, useState } from "react";
import { Err } from "../../components";
import { call, cls, useCall, useNav } from "../../lib";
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
  const [error, setError] = useState<string | null>(null);
  const check = async (fresh: boolean) => {
    setBusy(true);
    try {
      setRows(await call<ProgramRow[]>("programs.check", { fresh }));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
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
      <Err error={error && `Couldn't look for them: ${error}`} />
      <button onClick={() => void check(true)} disabled={busy} data-testid="first-run-check-again">
        {busy ? "Checking…" : "Check again"}
      </button>
    </div>
  );
}

/**
 * First run: shown on Home until a pipeline has run. Four steps, each a link to the place that does
 * it, with the ones already done ticked. Nothing here is sample data, and nothing runs until a
 * pipeline is started.
 */
export function FirstRun({ provider, pipeline }: { provider: boolean; pipeline: boolean }) {
  const nav = useNav();
  const connectors = useCall<unknown[]>("connector.list", {}, ["config.changed", "app.ready"]);
  const steps = [
    {
      done: provider,
      title: "Choose an AI provider",
      text: "Who does the thinking. Pipeline steps never call an AI themselves: Night Shift does it through the provider you pick, and records every call and its cost.",
      button: "Set up a provider",
      go: () => nav.go("settings", { tab: "ai", view: "accounts" }),
      id: "first-run-provider",
    },
    {
      done: (connectors.data?.length ?? 0) > 0,
      title: "Connect where work comes from",
      text: "Slack, GitHub, a folder, a mailbox… Each one has a guided setup.",
      button: "Add a connector",
      go: () => nav.go("settings", { tab: "connectors" }),
      id: "first-run-connector",
    },
    {
      done: pipeline,
      title: "Make your first pipeline",
      text: "Start from a sample, or describe what you want and design one. New pipelines always arrive Stopped.",
      button: "Start from a sample or design one",
      go: () => nav.go("pipelines", { new: "1" }),
      id: "first-run-pipeline",
    },
    {
      done: false,
      title: "Run it",
      text: "Open it and press Test item… to see it work on one item, stopping before every action. Then press Start.",
      button: "Open Pipelines",
      go: () => nav.go("pipelines"),
      id: "first-run-start",
    },
  ];
  const next = steps.findIndex((s) => !s.done);
  return (
    <div className="home-first" data-testid="first-run">
      <h2>Four steps to the first shift</h2>
      <p className="dim">About ten minutes. Nothing runs on its own until you press Start on a pipeline.</p>
      {!provider && <Programs />}
      <ol className="home-steps">
        {steps.map((s, i) => (
          <li key={s.id} className={cls(s.done && "done")}>
            <span className="home-step-n mono" role="img" aria-label={s.done ? `Step ${i + 1}, done` : `Step ${i + 1}`}>
              {s.done ? "✓" : i + 1}
            </span>
            <div className="home-step-text">
              <b>{s.title}</b>
              {!s.done && <span className="dim small">{s.text}</span>}
            </div>
            <button className={i === next ? "primary" : undefined} onClick={s.go} data-testid={s.id}>
              {s.button}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
