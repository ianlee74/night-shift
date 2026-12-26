import { Field, FieldGroup } from "../../../components";
import type { Step } from "../types";
import { isCodeHost } from "./ctx";
import { ConnectorSelect, List, RepoInput, SkillPicker } from "./editors";
import { PromptField, type KindProps } from "./kind";

/** An AI Work step: one answer, or an agent in a workspace. */
export function BuildFields({ s, set, fields, ctx }: KindProps) {
  return (
    <>
      <Field label="Mode">
        <select value={s.mode ?? "text"} onChange={(e) => set({ mode: e.target.value as Step["mode"] })}>
          <option value="text">One AI answer</option>
          <option value="agent">Agent run in a workspace</option>
        </select>
      </Field>
      <PromptField s={s} set={set} fields={fields} />
      {s.mode === "agent" && (
        <>
          <Field label="Workspace">
            <select
              value={s.workspace?.type ?? "folder"}
              onChange={(e) => {
                const code = ctx.connectors.find((c) => isCodeHost(ctx, c.type))?.id ?? "";
                const repo = s.workspace && "repo" in s.workspace ? s.workspace.repo : undefined;
                set({
                  workspace:
                    e.target.value === "git"
                      ? { type: "git", connector: s.workspace && "connector" in s.workspace ? s.workspace.connector : code, ...(repo ? { repo } : {}), branchPrefix: "night-shift/" }
                      : e.target.value === "repo"
                        ? { type: "repo", connector: s.workspace && "connector" in s.workspace ? s.workspace.connector : code, ...(repo ? { repo } : {}) }
                        : { type: "folder" },
                });
              }}
            >
              <option value="folder">A folder of its own</option>
              <option value="git">A git worktree of a repo</option>
              <option value="repo">The repo's local checkout (read only)</option>
            </select>
          </Field>
          {s.workspace?.type === "repo" && (
            <>
              <Field label="Code connection" help="A GitHub or Azure DevOps connection. The step reads the repo's Local checkout from the pipeline's project, as it is, with no worktree. It may not change files there; it writes only in a scratch folder of its own, outside the repo.">
                <ConnectorSelect value={s.workspace.connector} connectors={ctx.connectors.filter((c) => isCodeHost(ctx, c.type))} onChange={(v) => set({ workspace: { ...(s.workspace as { type: "repo"; connector: string }), connector: v ?? "" } })} />
              </Field>
              <Field label="Repo" help="One of the project's repos (owner/name on GitHub, project/repo on Azure DevOps); empty uses the item's repo, else the project's first.">
                <RepoInput value={s.workspace.repo} connector={s.workspace.connector} project={ctx.pipeline.project} onChange={(repo) => set({ workspace: { ...(s.workspace as { type: "repo"; connector: string }), repo } })} />
              </Field>
            </>
          )}
          {s.workspace?.type === "git" && (
            <>
              <Field label="Code connection" help="A GitHub or Azure DevOps connection: the repo comes from the pipeline's project.">
                <ConnectorSelect value={s.workspace.connector} connectors={ctx.connectors.filter((c) => isCodeHost(ctx, c.type))} onChange={(v) => set({ workspace: { ...(s.workspace as object), type: "git", connector: v ?? "" } })} />
              </Field>
              <Field label="Repo" help="One of the project's repos (owner/name on GitHub, project/repo on Azure DevOps); empty uses the item's repo, else the project's first.">
                <RepoInput value={s.workspace.repo} connector={s.workspace.connector} project={ctx.pipeline.project} onChange={(repo) => set({ workspace: { ...(s.workspace as { type: "git"; connector: string }), repo } })} />
              </Field>
              <Field
                label="Shared branch (optional)"
                help="A branch several items or pipelines take turns on, e.g. sdlc/issue-{{data.number}}: the worktree starts from it when it's on the remote, one item works on it at a time, and pushes merge in what others pushed. Its {{fields}} must hold numbers or plain words. Empty: a branch of the item's own."
              >
                <input
                  className="mono"
                  value={s.workspace.branch ?? ""}
                  placeholder="sdlc/issue-{{data.number}}"
                  onChange={(e) => set({ workspace: { ...(s.workspace as { type: "git"; connector: string }), branch: e.target.value.trim() || undefined } })}
                  data-testid="workspace-branch"
                />
              </Field>
              {!s.workspace.branch && (
                <Field label="Branch prefix">
                  <input className="mono" value={s.workspace.branchPrefix ?? "night-shift/"} onChange={(e) => set({ workspace: { ...(s.workspace as { type: "git"; connector: string }), branchPrefix: e.target.value } })} />
                </Field>
              )}
            </>
          )}
          <FieldGroup label="Tools it may use" help="Empty for the defaults (file tools; in a git worktree also git status, diff, add and commit, never push; reading a local checkout: also git diff, log and show; Edit and Write reach only its scratch folder, outside the repo).">
            <List value={s.tools ?? []} onChange={(tools) => set({ tools: tools.length ? tools : undefined })} placeholder="Bash(npm test:*)" />
          </FieldGroup>
          {s.mode === "agent" && (
            // A div, not a Field (a label): a click on the label or help mustn't tick a skill.
            <div className="field">
              <span className="field-label">Skills it may use</span>
              <SkillPicker value={s.skills ?? []} onChange={(skills) => set({ skills: skills.length ? skills : undefined })} />
              <span className="field-help dim">Plugin skills from Settings → Plugins. Only the ones picked are loaded, and only Claude Code accounts can use them. A skill still uses only the tools above.</span>
            </div>
          )}
        </>
      )}
    </>
  );
}
