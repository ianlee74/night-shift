import { useState } from "react";
import { Err, Loading, Modal } from "../../components";
import { call, useAction, useCall } from "../../lib";
import type { Detail } from "./types";

export function RetryFromDialog({ w, onClose, onDone }: { w: Detail; onClose(): void; onDone(): void }) {
  const act = useAction();
  const pts = useCall<{
    pinned: number | null;
    current: number | null;
    pinnedLabel?: string;
    currentLabel?: string;
    at: string[];
    steps: { id: string; name: string; kind: string; visited: boolean; lastRunAt: number | null; inPinned: boolean; inCurrent: boolean }[];
    problems: { level: "error" | "warning"; message: string }[];
  }>("work.retry-points", { id: w.id });
  const d = pts.data;
  const [pick, setPick] = useState<string | null>(null);
  const [version, setVersion] = useState<"current" | "pinned">("current");
  const [note, setNote] = useState("");
  const step = pick ?? d?.at[0] ?? d?.steps[0]?.id ?? "";
  const target = d?.steps.find((s) => s.id === step);
  // Steps from the chosen one on that already ran as actions: they may write again.
  const actions = d ? d.steps.filter((s) => s.kind === "action" && s.visited) : [];
  const problems = (d?.problems ?? []).filter((p) => version === "current" || p.level !== "error");
  const errors = problems.some((p) => p.level === "error");
  const same = !!d && d.current === d.pinned;
  return (
    <Modal title={`Retry #${w.id} from a step`} onClose={onClose}>
      {!d ? (
        <Loading />
      ) : (
        <>
          <label className="field">
            <span>Start at</span>
            <select value={step} onChange={(e) => setPick(e.target.value)} data-testid="retry-from-step">
              {d.steps.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {d.at.includes(s.id) ? " (where it stopped)" : s.visited ? " (ran before)" : ""}
                </option>
              ))}
            </select>
          </label>
          {!same && (
            <label className="field">
              <span>Pipeline version</span>
              <select value={version} onChange={(e) => setVersion(e.target.value as "current" | "pinned")}>
                <option value="current">As it is now ({d.currentLabel ?? d.current})</option>
                <option value="pinned">The version it started with ({d.pinnedLabel ?? d.pinned})</option>
              </select>
            </label>
          )}
          <label className="field">
            <span>Note for the step</span>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Optional: sent to an AI Work step when it resumes" />
          </label>
          {problems.map((p, i) => (
            <p key={i} className={p.level === "error" ? "bad-box" : "warn-box"}>
              {p.message}
            </p>
          ))}
          {actions.length > 0 && (
            <p className="warn-box">
              {actions.map((s) => s.name).join(", ")} already ran. Running from {target?.name ?? "here"} may run {actions.length === 1 ? "it" : "them"} again.
            </p>
          )}
          <p className="dim small">It keeps its worktree, sessions and fields. Steps from here on run again, so an action that writes (a comment, a pull request) may write again.</p>
        </>
      )}
      <Err error={act.error ?? pts.error} />
      <div className="row">
        <span className="grow" />
        <button onClick={onClose}>Close</button>
        <button
          className="primary"
          disabled={act.busy || !d || !step || errors}
          onClick={() => void act.attempt(() => call("work.retry-from", { id: w.id, step, version, ...(note.trim() ? { note: note.trim() } : {}) }), "Running again.").then((r) => r.ok && onDone())}
          data-testid="retry-from-go"
        >
          Retry from here
        </button>
      </div>
    </Modal>
  );
}
