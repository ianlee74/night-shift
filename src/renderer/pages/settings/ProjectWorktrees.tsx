import { useState } from "react";
import { Err, Field } from "../../components";
import { call, useAction, useCall } from "../../lib";
import type { Workspace } from "../../../shared/workspace";
import { type Project, CONFIG, repoKey } from "./project-model";

/** Where the project's worktrees go and what runs in a new one. */

/** Where "the app's default" puts a project's worktrees: its folder in Settings → App's, else the data folder. */
function useDefaultWorktrees(projectId: string): string {
  const d = useCall<{ folder: string | null; dataFolder: string }>("worktrees.get", {}, CONFIG);
  if (!d.data) return "the app's default folder";
  const f = d.data.folder;
  if (!f) return "Night Shift's data folder";
  const sep = f.includes("\\") || !f.includes("/") ? "\\" : "/";
  return `${f.replace(/[\\/]+$/, "")}${sep}${projectId}`;
}

export function Worktrees(props: { p: Project; ws: Workspace; set(w: Partial<Workspace>): void }) {
  const wt = props.ws.worktrees;
  const def = useDefaultWorktrees(props.p.id);
  const put = (w: Partial<Workspace["worktrees"]>) => props.set({ worktrees: { ...wt, ...w } });
  const tryIt = useAction();
  const [repo, setRepo] = useState(props.ws.repos[0]?.repo ?? "");
  return (
    <div className="pj-panel">
      <div>
        <span className="mono small dim">every repo in {props.p.name}</span>
        <h2 className="pj-panel-title">Worktrees</h2>
        <span className="small dim">Each item's AI Work step gets its own copy of the repo to work in.</span>
      </div>
      <label className="toggle">
        <input type="checkbox" checked={!!wt.required} onChange={(e) => put({ required: e.target.checked || undefined })} data-testid="worktree-required" />
        <span>Every agent run works in a worktree</span>
      </label>
      <span className="small dim">
        {wt.required
          ? props.ws.repos.length
            ? `An AI Work agent step without a git workspace of its own still gets one: of the item's repo (its repo field), else ${props.ws.repos[0]!.repo}. An item's steps share it, on one branch.`
            : "Add a repo under Code first: agent steps fail without one."
          : "Off: only AI Work steps with a git workspace get a worktree; other agent runs get an empty folder."}
      </span>
      <fieldset className="pj-radios">
        <legend className="small dim">Where they're made</legend>
        {(
          [
            ["data", `In the app's default folder (${def})`],
            ["beside", "Beside each checkout (<checkout>.worktrees)"],
            ["folder", "In this folder"],
          ] as const
        ).map(([v, label]) => (
          <label key={v} className="toggle">
            <input type="radio" name={`wt-${props.p.id}`} checked={wt.where === v} onChange={() => put({ where: v })} />
            <span>{label}</span>
          </label>
        ))}
        {wt.where === "folder" && <input className="mono" aria-label="Worktree folder" placeholder="e.g. D:\worktrees\my-game" value={wt.folder ?? ""} onChange={(e) => put({ folder: e.target.value || undefined })} />}
      </fieldset>
      <div className="pj-grid2">
        <Field label="Branches start with" help="A step's own prefix wins.">
          <input className="mono" value={wt.branchPrefix ?? ""} placeholder="night-shift/" onChange={(e) => put({ branchPrefix: e.target.value || undefined })} />
        </Field>
        <Field label="At most open at once" help="More wait their turn. An item that changes several repos counts once.">
          <input className="mono" inputMode="numeric" value={wt.max ?? ""} placeholder="no limit" onChange={(e) => put({ max: Number(e.target.value) > 0 ? Math.floor(Number(e.target.value)) : undefined })} />
        </Field>
      </div>
      <Field label="Keep a failed item's worktree" help="One with uncommitted changes is always kept.">
        <select value={wt.keepFailedDays ?? ""} onChange={(e) => put({ keepFailedDays: e.target.value === "" ? undefined : Number(e.target.value) })}>
          <option value="">Until I remove it</option>
          <option value="0">Remove it at the next clean-up</option>
          <option value="1">1 day</option>
          <option value="7">7 days</option>
          <option value="30">30 days</option>
        </select>
      </Field>
      <Field label="Run after making one" help="Runs in the new worktree, with the project's variables, before the agent starts. If it fails, the step fails and says why.">
        <textarea className="mono" rows={2} value={wt.setup ?? ""} placeholder="e.g. npm ci" onChange={(e) => put({ setup: e.target.value || undefined })} />
      </Field>
      {props.ws.repos.length > 0 && (
        <div className="pj-try">
          <div className="row">
            <select aria-label="Repo to try" value={repo} onChange={(e) => setRepo(e.target.value)}>
              {props.ws.repos.map((r) => (
                <option key={repoKey(r)} value={r.repo}>
                  {r.repo}
                </option>
              ))}
            </select>
            <button disabled={tryIt.busy || !repo} onClick={() => void tryIt.run(() => call<{ ok: boolean; output: string; ms: number }>("project.try-worktree", { id: props.p.id, repo }), (r) => `${r.ok ? "It worked" : "The setup failed"} (${Math.round(r.ms / 1000)}s).${r.output ? `\n${r.output.slice(-800)}` : ""}`)}>
              {tryIt.busy ? "Trying…" : "Try it: make a test worktree"}
            </button>
          </div>
          <span className="small dim">Uses the saved settings: makes one where they go, runs the setup, then removes it. No AI is used.</span>
          <Err error={tryIt.error} />
          {tryIt.done && <pre className="pj-term">{tryIt.done}</pre>}
        </div>
      )}
    </div>
  );
}
