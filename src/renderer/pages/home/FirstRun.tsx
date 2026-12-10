import { useNav } from "../../lib";
import "./home.css";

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
