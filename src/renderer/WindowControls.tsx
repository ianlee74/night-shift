import { useEffect, useState } from "react";
import { cls } from "./lib";
import { confirmLeave } from "./unsaved";

/** The window's state, followed. Null where there is no window to ask (a page rendered on its own). */
export function useWindowState() {
  const [state, setState] = useState({ maximized: false, fullScreen: false });
  useEffect(() => {
    void window.nightShift.window?.("state").then((s) => s && setState(s));
    return window.nightShift.on("window.state", (s) => setState(s as typeof state));
  }, []);
  return [state, setState] as const;
}

/**
 * Closes the window, asking first when something isn't saved. An app that takes `unsaved` asks by
 * itself, in the same question as the steps still running, so it isn't asked twice.
 */
async function closeWindow() {
  if (!window.nightShift.unsaved && !(await confirmLeave())) return;
  void window.nightShift.window("close");
}

/**
 * Minimize, maximize and close, for a window without a Windows frame. An open dialog puts everything
 * outside it out of reach, so it draws its own set (`inDialog`) exactly over the title bar's.
 */
export function WindowControls({ inDialog }: { inDialog?: boolean }) {
  const [state, setState] = useWindowState();
  const ns = window.nightShift;
  // macOS keeps its own traffic-light buttons.
  if (ns.platform === "darwin" || state.fullScreen) return null;
  const id = (s: string) => (inDialog ? undefined : s);
  return (
    <div className={cls("tb-controls", inDialog && "in-dialog")}>
      <button className="tb-win" onClick={() => void ns.window("minimize")} aria-label="Minimize" title="Minimize" data-testid={id("window-minimize")}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M0 5.5h10" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
      <button
        className="tb-win"
        onClick={() => void ns.window("maximize").then((s) => s && setState(s))}
        aria-label={state.maximized ? "Restore" : "Maximize"}
        title={state.maximized ? "Restore Down" : "Maximize"}
        data-testid={id("window-maximize")}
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
      {/* Named apart in a dialog, whose own ✕ is "Close". */}
      <button className="tb-win tb-close" onClick={() => void closeWindow()} aria-label={inDialog ? "Close Night Shift" : "Close"} title={inDialog ? "Close Night Shift" : "Close"} data-testid={id("window-close")}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
    </div>
  );
}
