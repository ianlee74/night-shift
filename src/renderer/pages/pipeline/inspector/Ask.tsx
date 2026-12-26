import { CheckField, Field, FieldGroup } from "../../../components";
import { FieldText } from "../../../FieldText";
import { List } from "./editors";
import type { KindProps } from "./kind";

/** An Ask me step: the question, its choices of answer and where else it is asked. */
export function AskFields({ s, set, fields, ctx }: KindProps) {
  return (
    <>
      <Field label="Question" help="Sent to you (Settings → App → You). {{field}} fills in fields.">
        <FieldText multiline value={s.question ?? ""} onChange={(question) => set({ question })} offers={fields.offered} known={fields.known} testid="ask-question" />
      </Field>
      {(s.onSource || ctx.pipeline.triggers.some((t) => ctx.answerable?.(ctx.connectors.find((c) => c.id === t.connector)?.type ?? ""))) && (
        <CheckField
          label="Also ask on the issue"
          help="Posts the question as a comment on the GitHub issue or pull request the item came from. It can be answered by a comment there, from anyone who can write to the repo, or in Needs you. An answer given in Needs you is posted on the issue too, with its note."
          on={!!s.onSource}
          onChange={(on) => set({ onSource: on || undefined })}
          testid="ask-on-source"
        />
      )}
      <FieldGroup label="Checklist">
        <List value={s.checklist ?? []} onChange={(checklist) => set({ checklist })} placeholder="Tests pass" fields={fields} />
      </FieldGroup>
      <Field label="Chat with an AI work session" help="While it waits you can talk to that AI work step's session, or open it.">
        <select value={s.session ?? ""} onChange={(e) => set({ session: e.target.value || undefined })}>
          <option value="">None</option>
          {ctx.pipeline.steps
            .filter((x) => x.kind === "build" && x.mode === "agent")
            .map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
        </select>
      </Field>
      <Field label="Questions from field" help="A field of type questions that an AI step wrote. Its questions show as option buttons.">
        <select value={s.questions ?? ""} onChange={(e) => set({ questions: e.target.value || undefined, ...(e.target.value ? {} : { goOn: undefined }) })} data-testid="ask-questions">
          <option value="">None</option>
          {[...new Set(ctx.pipeline.steps.flatMap((x) => Object.entries(x.writes ?? {}).filter(([, t]) => t === "questions").map(([k]) => k)))].map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
      </Field>
      {s.questions && (
        <Field label="When every question is answered, go on by" help="After a 5 second countdown you can stop. Without one, you press an output yourself.">
          <select value={s.goOn ?? ""} onChange={(e) => set({ goOn: e.target.value || undefined })} data-testid="ask-go-on">
            <option value="">Wait for my button</option>
            {(s.outputs ?? []).map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </Field>
      )}
    </>
  );
}
