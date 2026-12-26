import { useState } from "react";
import { ConfirmDialog, Err, Field, StatusText } from "../../components";
import { useUnsaved } from "../../unsaved";
import { call, useAction, useCall } from "../../lib";
import type { Workspace } from "../../../shared/workspace";
import { type Project, CONFIG } from "./project-model";

/** The project's variables and secrets. */

/** The unsaved entry of a variable that is typed but not added: it goes when this panel closes. */
export const variableKey = (project: string) => `variable:${project}`;

export function Variables(props: { p: Project; ws: Workspace; set(w: Partial<Workspace>): void }) {
  const env = props.ws.env;
  const secrets = useCall<string[]>("secret.list", { scope: "project", id: props.p.id }, CONFIG);
  const act = useAction();
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [secret, setSecret] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  useUnsaved(variableKey(props.p.id), value !== "", key ? `the variable ${key}, not added yet` : "a variable that isn't added yet");
  const prefix = `project:${props.p.id}:`;
  const ok = /^[A-Za-z_][A-Za-z0-9_]*$/.test(key);
  const add = async () => {
    // A secret that couldn't be saved stays in the box: it can't be read back from anywhere.
    if (secret && !(await act.attempt(() => call("secret.set", { scope: "project", id: props.p.id, name: key, value }), `Saved the secret ${key}.`)).ok) return;
    if (!secret) props.set({ env: { ...env, [key]: value } });
    setKey("");
    setValue("");
  };
  const removeSecret = async (name: string) => {
    if ((await act.attempt(() => call("secret.delete", { scope: "project", id: props.p.id, name }), `Deleted the secret ${name}.`)).ok) setDeleting(null);
  };
  return (
    <div className="pj-panel">
      <div>
        <span className="mono small dim">for agent runs and the setup command</span>
        <h2 className="pj-panel-title">Variables</h2>
      </div>
      <ul className="set-rows">
        {Object.entries(env).map(([k, v]) => (
          <li key={k}>
            <span className="mono">{k}</span>
            <span className="mono dim grow">{v}</span>
            <button className="link" aria-label={`Remove ${k}`} onClick={() => props.set({ env: Object.fromEntries(Object.entries(env).filter(([x]) => x !== k)) })}>
              Remove
            </button>
          </li>
        ))}
        {(secrets.data ?? []).map((n) => {
          const name = n.slice(prefix.length);
          return (
            <li key={n}>
              <span className="mono">{name}</span>
              <span className="mono dim grow">•••• secret</span>
              <button className="link" aria-label={`Remove secret ${name}`} onClick={() => setDeleting(name)}>
                Remove…
              </button>
            </li>
          );
        })}
        {!Object.keys(env).length && !secrets.data?.length && <li className="dim small">None yet.</li>}
      </ul>
      <form
        className="pj-grid2"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) void add();
        }}
      >
        <Field label="Name">
          <input className="mono" value={key} onChange={(e) => setKey(e.target.value)} placeholder="NODE_ENV" />
        </Field>
        <Field label="Value">
          <input className="mono" type={secret ? "password" : "text"} value={value} onChange={(e) => setValue(e.target.value)} autoComplete="off" />
        </Field>
        <label className="toggle">
          <input type="checkbox" checked={secret} onChange={(e) => setSecret(e.target.checked)} />
          <span>Secret: saved encrypted now, never shown again</span>
        </label>
        <button disabled={!ok || act.busy}>{secret ? "Save secret" : "Add"}</button>
      </form>
      <span className="small dim">{secret ? "A secret is saved as soon as you press Save secret." : "A variable is kept once you Save the project. Secrets are saved, and removed, at once."}</span>
      {key && !ok && <span className="small bad">Letters, digits and _, not starting with a digit.</span>}
      <StatusText text={act.done} />
      {deleting && (
        <ConfirmDialog title={`Delete the secret ${deleting}?`} confirm="Delete" busy={act.busy} error={act.error} onConfirm={() => void removeSecret(deleting)} onClose={() => setDeleting(null)} testId="secret-delete">
          <p>It's deleted at once, whether or not you save the project, and can't be shown or brought back. Runs that use it no longer get it.</p>
        </ConfirmDialog>
      )}
      <Err error={deleting ? secrets.error : (act.error ?? secrets.error)} />
    </div>
  );
}
