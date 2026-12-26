import { Field, FieldGroup } from "../../../components";
import { FieldText } from "../../../FieldText";
import type { Step } from "../types";
import { FieldsHere, List, Rules } from "./editors";
import { PromptField, type KindProps } from "./kind";

/** A Decide step: by AI, a decision maker, rules or code. */
export function DecisionFields({ s, set, setOutputs, names, fields, ctx }: KindProps) {
  const functions = ctx.functions.filter((f) => f.step === "decision");
  return (
    <>
      <Field label="Decides by">
        <select value={s.method ?? "ai"} onChange={(e) => { const method = e.target.value as Step["method"]; const llm = (m?: string) => m === "decider" ? "decider" : m === "ai" || !m ? "ai" : "other"; set({ method, ...(llm(method) !== llm(s.method) ? { model: "auto" } : {}) }); }} data-testid="decision-method">
          <option value="ai">AI</option>
          <option value="decider">AI Decision Maker</option>
          <option value="rule">Rules</option>
          <option value="code">Code</option>
        </select>
      </Field>
      {s.method === "decider" && (
        <Field label="Question" help="What the decision maker is asked, e.g. Is this a bug report? Its choices are the Outputs; the item is given as context. {{field}} fills in fields. Type {{ to pick one.">
          <FieldText multiline value={s.prompt ?? ""} onChange={(prompt) => set({ prompt })} offers={fields.offered} known={fields.known} placeholder="Which way should this item go?" testid="step-question" />
        </Field>
      )}
      {(s.method ?? "ai") === "ai" && <PromptField s={s} set={set} fields={fields} />}
      {s.method === "rule" && (
        <>
          <div {...names}>
            <FieldGroup label="Rules" help="The first rule that holds picks the output.">
              <Rules value={s.rules ?? []} onChange={(rules) => setOutputs({ rules })} />
            </FieldGroup>
          </div>
          <FieldsHere fields={fields.offered} />
          <div {...names}>
            <Field label="Otherwise">
              <input value={s.else ?? ""} onChange={(e) => setOutputs({ else: e.target.value || undefined })} placeholder="output when no rule holds" />
            </Field>
          </div>
        </>
      )}
      {s.method === "code" && (
        <>
          <Field label="Function" help="From an installed module. Or run a script file, sandboxed.">
            <select value={s.code?.module ?? ""} onChange={(e) => set({ code: { ...s.code, module: e.target.value || undefined } })}>
              <option value="">A script file…</option>
              {functions.map((f) => (
                <option key={f.name} value={f.name}>
                  {f.title}
                </option>
              ))}
            </select>
          </Field>
          {!s.code?.module && (
            <Field label="Script (.mjs)" help="Reads {fields} on stdin, prints {output, fields}. It can read only its own file.">
              <input className="mono" value={s.code?.script ?? ""} onChange={(e) => set({ code: { ...s.code, script: e.target.value || undefined } })} />
            </Field>
          )}
          <FieldGroup label="Fields it reads">
            <List value={s.reads ?? []} onChange={(reads) => set({ reads })} placeholder="field" />
          </FieldGroup>
        </>
      )}
    </>
  );
}
