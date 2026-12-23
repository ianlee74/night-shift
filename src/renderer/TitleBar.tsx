import { useEffect, useRef, useState } from "react";
import logo from "../../build/icon-small.svg?url";
import { allPaused, clock, countdown } from "../shared/limits";
import type { UpdateState } from "../shared/update";
import { AssistantIcon } from "./icons";
import { useLimits } from "./LimitsMeter";
import { runInAssistant, useNav, useNow } from "./lib";
import { ReportButton } from "./ReportButton";

/**
 * The window's title bar, drawn by the page because the window has no Windows frame: the logo and
 * name on the left, the AI paused notice (only while every AI account is paused by a usage limit,
 * counting down to the first reset), the Update Now button (only while an update is available), the report
 * button (a bug icon that starts /report in the Assistant), the Assistant toggle and the minimize,
 * maximize and close buttons on the right.
 * The empty part drags the window; double-clicking it maximizes.
 */
export function TitleBar({ assistantOpen, onAssistant }: { assistantOpen: boolean; onAssistant: () => void }) {
  const [state, setState] = useState({ maximized: false, fullScreen: false });
  const ns = window.nightShift;
  // macOS keeps its own traffic-light buttons on the left.
  const mac = ns.platform === "darwin";
  useEffect(() => {
    void ns.window?.("state").then((s) => s && setState(s));
    return ns.on("window.state", (s) => setState(s as typeof state));
  }, [ns]);
  if (state.fullScreen) return null;
  return (
    <header className={mac ? "titlebar mac" : "titlebar"} data-testid="titlebar">
      <img className="tb-logo" src={logo} alt="" width={16} height={16} />
      <span className="tb-name">Night Shift</span>
      <span className="grow" />
      <AiPauseNotice />
      <UpdateButton />
      <ReportButton onReport={() => runInAssistant("/report")} />
      <button
        className={assistantOpen ? "tb-btn on" : "tb-btn"}
        onClick={onAssistant}
        aria-pressed={assistantOpen}
        aria-label={assistantOpen ? "Hide the Assistant" : "Show the Assistant"}
        title={`${assistantOpen ? "Hide" : "Show"} the Assistant (Ctrl+K)`}
        data-testid="assistant-toggle"
      >
        <AssistantIcon size={16} filled={assistantOpen} />
      </button>
      {!mac && (
        <div className="tb-controls">
          <button className="tb-win" onClick={() => void ns.window("minimize")} aria-label="Minimize" title="Minimize" data-testid="window-minimize">
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M0 5.5h10" stroke="currentColor" strokeWidth="1" />
            </svg>
          </button>
          <button
            className="tb-win"
            onClick={() => void ns.window("maximize").then((s) => s && setState(s))}
            aria-label={state.maximized ? "Restore" : "Maximize"}
            title={state.maximized ? "Restore Down" : "Maximize"}
            data-testid="window-maximize"
          >
            {state.maximized ? (
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1">
                <rect x="0.5" y="2.5" width="7" height="7" rx="1" />
                <path d="M2.5 2.5V1.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-1" />
              </svg>
            ) : (
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1">
                <rect x="0.5" y="0.5" width="9" height="9" rx="1" />
              </svg>
            )}
          </button>
          <button className="tb-win tb-close" onClick={() => void ns.window("close")} aria-label="Close" title="Close" data-testid="window-close">
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" stroke="currentColor" strokeWidth="1" />
            </svg>
          </button>
        </div>
      )}
    </header>
  );
}

/** "AI paused · resumes in …", shown while every AI account is held by a usage limit or spend cap. */
function AiPauseNotice() {
  const lim = useLimits();
  const paused = allPaused(lim.data ?? {});
  if (!paused) return null;
  return <PauseCountdown until={paused.until} reload={lim.reload} />;
}

/** The ticking part, mounted only while the notice shows, so the 1 s timer re-renders nothing else. */
function PauseCountdown({ until, reload }: { until: string; reload: () => Promise<void> }) {
  const nav = useNav();
  const now = useNow(1000);
  const left = Date.parse(until) - now;
  const reloaded = useRef<string | null>(null);
  const over = left <= 0;
  useEffect(() => {
    if (over && reloaded.current !== until) {
      reloaded.current = until;
      void reload();
    }
  }, [over, until, reload]);
  if (over) return null;
  const at = clock(until);
  return (
    <button
      className="tb-pause"
      role="status"
      aria-label={`All AI work is paused until ${at}`}
      title={`All AI accounts hit their usage limits. AI work is held until ${at}. Click to see your accounts.`}
      onClick={() => nav.go("settings", { tab: "ai", view: "accounts" })}
      data-testid="ai-pause-notice"
    >
      <span aria-hidden="true">AI paused · resumes in {countdown(left)}</span>
    </button>
  );
}

/** "Update Now", shown while a newer version is available. Pressing it updates and restarts. */
function UpdateButton() {
  const ns = window.nightShift;
  const [u, setU] = useState<UpdateState>({ phase: "none" });
  useEffect(() => {
    void ns.update?.("state").then((s) => s && setU(s));
    return ns.on("update.state", (s) => setU(s as UpdateState));
  }, [ns]);
  if (u.phase === "none" || u.phase === "installing") return null;
  const busy = u.phase === "downloading" && u.installAfter;
  const label = busy ? `Updating… ${u.percent}%` : "Update Now";
  const tip = busy
    ? `Downloading Night Shift ${u.version}`
    : u.phase === "error"
      ? `The update failed: ${u.message}. Press to try again.`
      : `Install Night Shift ${u.version} and restart`;
  return (
    <button
      className="tb-update"
      disabled={busy}
      onClick={() => void ns.update?.("install").then((s) => s && setU(s))}
      aria-label={label}
      title={tip}
      data-testid="update-now"
    >
      {label}
    </button>
  );
}
