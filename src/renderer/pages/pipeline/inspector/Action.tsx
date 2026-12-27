import { CheckField, Field, FieldGroup, JsonField } from "../../../components";
import { FieldText } from "../../../FieldText";
import { ToolInput } from "../../../ToolInput";
import { ConnectorSelect, FieldsHere, Rules, Save, ToolSelect } from "./editors";
import type { KindProps } from "./kind";

/** An Action or a Monitor step: a built-in function or a connection's tool, with its input and rules. */
export function ActionFields({ s, set, setOutputs, names, fields, ctx }: KindProps) {
  const prInput = (k: string) => String((s.input as Record<string, unknown> | undefined)?.[k] ?? "");
  const setPr = (o: Record<string, unknown>) => set({ input: { ...((s.input as object) ?? {}), ...o } });
  const fnFor = (k: string) => ctx.functions.filter((f) => f.step === k);
  return (
    <>
      {(s.kind === "action" || fnFor("monitor").length > 0) && (
        <Field label={s.kind === "monitor" ? "Watches" : "Does"}>
          <select
            value={s.function ? `fn:${s.function}` : "tool"}
            onChange={(e) => (e.target.value === "tool" ? set({ function: undefined }) : set({ function: e.target.value.slice(3), connector: undefined, tool: undefined, ...(e.target.value === "fn:react-to-source" ? { input: { emoji: "eyes" } } : e.target.value === "fn:reply-to-source" ? { input: { text: "" } } : e.target.value === "fn:mark-blocked" ? { input: {} } : e.target.value === "fn:open-prs" ? { input: { title: "{{title}}", body: "{{result}}", closes: "" } } : e.target.value === "fn:watch-prs" || e.target.value === "fn:close-prs" ? { input: {} } : e.target.value === "fn:project-log" ? { input: { text: "" } } : e.target.value === "fn:work-status" ? { input: { about: "{{body}}" } } : {}) }))}
            data-testid="action-does"
          >
            <option value="tool">{s.kind === "monitor" ? "What a connection's tool reads" : "Call a connection's tool"}</option>
            {fnFor(s.kind).map((f) => (
              <option key={f.name} value={`fn:${f.name}`}>
                {f.title}
              </option>
            ))}
          </select>
        </Field>
      )}
      {!s.function && (
        <>
          <Field label="Connection">
            <ConnectorSelect value={s.connector} connectors={ctx.connectors} onChange={(connector) => set({ connector, tool: undefined })} />
          </Field>
          <Field label={s.kind === "monitor" ? "Read tool" : "Tool"}>
            <ToolSelect connector={s.connector} value={s.tool} onChange={(tool) => set({ tool })} access={s.kind === "monitor" ? "read" : "write"} />
          </Field>
          {s.tool && (
            <Field label="Input" help="Type {{ or press Insert field to use a field from the item or an earlier step.">
              <ToolInput connector={s.connector} type={ctx.connectors.find((c) => c.id === s.connector)?.type} tool={s.tool} value={s.input} onChange={(input) => set({ input })} fields={fields} />
            </Field>
          )}
          <FieldGroup label="Save from the result">
            <Save value={s.save ?? {}} onChange={(save) => set({ save })} />
          </FieldGroup>
        </>
      )}
      {s.function === "reply-to-source" && (
        <Field label="Reply text" help="Answers where the item came from: the Slack thread, the Discord message, the GitHub issue, the ticket.">
          <FieldText multiline value={String((s.input as { text?: string } | undefined)?.text ?? "")} onChange={(text) => set({ input: { text } })} offers={fields.offered} known={fields.known} testid="reply-text" />
        </Field>
      )}
      {s.function === "react-to-source" && (
        <>
          <Field label="Emoji" help="Its name without colons, e.g. eyes or white_check_mark. For Discord, the emoji itself works too. Goes on the message that asked.">
            <input className="mono" value={String((s.input as { emoji?: string } | undefined)?.emoji ?? "")} onChange={(e) => set({ input: { ...((s.input as object) ?? {}), emoji: e.target.value } })} placeholder="eyes" data-testid="react-emoji" />
          </Field>
          <CheckField label="Take it away instead" help="Removes the bot's reaction with this emoji, e.g. :eyes: once the work is done." on={!!(s.input as { remove?: boolean } | undefined)?.remove} onChange={(on) => set({ input: { ...((s.input as object) ?? {}), remove: on || undefined } })} testid="react-remove" />
        </>
      )}
      {s.function === "mark-blocked" && (
        <Field label="Blocked by (optional)" help="Issues to link as blocking this one first. Left empty, its blocked-by links as they are now.">
          <FieldText value={Array.isArray((s.input as { on?: unknown } | undefined)?.on) ? ((s.input as { on: string[] }).on).join(", ") : String((s.input as { on?: string } | undefined)?.on ?? "")} onChange={(on) => set({ input: on.trim() ? { on } : {} })} offers={fields.offered} known={fields.known} testid="blocked-by" />
        </Field>
      )}
      {s.function === "project-log" && (
        <>
          <Field label="Text" help="Written to this project's log as plain text. Type {{ or press Insert field to use a field from the item or an earlier step.">
            <FieldText multiline value={String((s.input as { text?: string } | undefined)?.text ?? "")} onChange={(text) => set({ input: { ...((s.input as object) ?? {}), text } })} offers={fields.offered} known={fields.known} testid="log-text" />
          </Field>
          <Field label="Title (optional)">
            <FieldText value={String((s.input as { title?: string } | undefined)?.title ?? "")} onChange={(title) => set({ input: { ...((s.input as object) ?? {}), title: title || undefined } })} offers={fields.offered} known={fields.known} testid="log-title" />
          </Field>
          <Field label="Level">
            <select value={String((s.input as { level?: string } | undefined)?.level ?? "info")} onChange={(e) => set({ input: { ...((s.input as object) ?? {}), level: e.target.value === "info" ? undefined : e.target.value } })} data-testid="log-level">
              <option value="info">Info</option>
              <option value="success">Success</option>
              <option value="warning">Warning</option>
              <option value="error">Error</option>
            </select>
          </Field>
        </>
      )}
      {s.function === "open-prs" && (
        <>
          <Field label="Title" help="Opens a pull request in every repo the item changed, the one it started in last.">
            <FieldText value={prInput("title")} onChange={(title) => setPr({ title })} offers={fields.offered} known={fields.known} testid="prs-title" />
          </Field>
          <Field label="Description">
            <FieldText multiline value={prInput("body")} onChange={(body) => setPr({ body })} offers={fields.offered} known={fields.known} testid="prs-body" />
          </Field>
          <Field label="Closes (optional)" help="The issue, e.g. {{ref}}. Only the pull request that merges last closes it; the others say they're part of it.">
            <FieldText value={prInput("closes")} onChange={(closes) => setPr({ closes: closes || undefined })} offers={fields.offered} known={fields.known} testid="prs-closes" />
          </Field>
          <CheckField label="Open as drafts" help="Off: one that is already open as a draft is marked ready." on={(s.input as { draft?: boolean } | undefined)?.draft === true} onChange={(on) => setPr({ draft: on || undefined })} testid="prs-draft" />
        </>
      )}
      {(s.function === "watch-prs" || s.function === "close-prs") && (
        <>
          <Field label={s.function === "watch-prs" ? "Branch (optional)" : "Branch"} help={`The branch the work is on in the repo it started in, e.g. sdlc/issue-{{data.number}}. Its branches in the project's other repos are found too.${s.function === "watch-prs" ? " Empty: the pull requests this item opened." : ""}`}>
            <FieldText value={prInput("branch")} onChange={(branch) => setPr({ branch: branch || undefined })} offers={fields.offered} known={fields.known} testid="prs-branch" />
          </Field>
          <Field label="Repo it started in (optional)" help="Empty: the repo the item came from.">
            <FieldText value={prInput("repo")} onChange={(repo) => setPr({ repo: repo || undefined })} offers={fields.offered} known={fields.known} testid="prs-repo" />
          </Field>
        </>
      )}
      {s.function === "watch-prs" && (
        <>
          <Field label="Pull request (optional)" help="The one in the repo it started in, used when none is open from the branch any more, e.g. {{pr}}.">
            <FieldText value={prInput("pr")} onChange={(pr) => setPr({ pr: pr || undefined })} offers={fields.offered} known={fields.known} testid="prs-pr" />
          </Field>
          <FieldGroup label="Save from the result">
            <Save value={s.save ?? {}} onChange={(save) => set({ save })} />
          </FieldGroup>
        </>
      )}
      {s.function === "close-prs" && (
        <>
          <Field label="Comment (optional)">
            <FieldText multiline value={prInput("comment")} onChange={(comment) => setPr({ comment: comment || undefined })} offers={fields.offered} known={fields.known} testid="prs-comment" />
          </Field>
          <CheckField label="Delete the branches too" on={(s.input as { deleteBranches?: boolean } | undefined)?.deleteBranches === true} onChange={(on) => setPr({ deleteBranches: on || undefined })} testid="prs-delete" />
        </>
      )}
      {s.function === "cancel-items-for-ref" && (
        <Field label="Reference (optional)" help="Cancels this project's other open items for it, each with its undo, as if you'd cancelled each. Empty: this item's own source (such as its GitHub issue).">
          <FieldText value={String((s.input as { ref?: string } | undefined)?.ref ?? "")} onChange={(ref) => set({ input: ref.trim() ? { ref } : {} })} offers={fields.offered} known={fields.known} testid="cancel-ref" />
        </Field>
      )}
      {s.function === "work-status" && (
        <>
          <Field label="About (optional)" help="The question to look things up for, e.g. {{body}}: items it names by number or by words in their title are added with their steps, however old. Writes the field work_status, about this project's pipelines only.">
            <FieldText value={prInput("about")} onChange={(about) => setPr({ about: about || undefined })} offers={fields.offered} known={fields.known} testid="status-about" />
          </Field>
          <Field label="Finished in the last (days)">
            <input type="number" min={1} max={365} value={prInput("days")} placeholder="14" onChange={(e) => setPr({ days: e.target.value ? Number(e.target.value) : undefined })} data-testid="status-days" />
          </Field>
        </>
      )}
      {s.function && s.function !== "work-status" && s.function !== "reply-to-source" && s.function !== "react-to-source" && s.function !== "git-push" && s.function !== "mark-blocked" && s.function !== "project-log" && s.function !== "cancel-items-for-ref" && !s.function.endsWith("-prs") && (
        <Field label="Settings">
          <JsonField value={s.config ?? {}} onChange={(config) => set({ config })} rows={4} label="Settings" />
        </Field>
      )}
      {s.kind === "monitor" && (
        <Field label="Check every (seconds)">
          <input type="number" min={10} value={s.everySec ?? 600} onChange={(e) => set({ everySec: Number(e.target.value) })} />
        </Field>
      )}
      <div {...names}>
        <FieldGroup label={s.kind === "monitor" ? "Rules (pick its output)" : "Rules (optional: pick an output other than done)"}>
          <Rules value={s.rules ?? []} onChange={(rules) => setOutputs({ rules })} />
        </FieldGroup>
      </div>
      <FieldsHere fields={fields.offered} />
    </>
  );
}
