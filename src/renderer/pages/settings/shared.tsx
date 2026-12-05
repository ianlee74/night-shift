import { useContext, useMemo, useState, type ReactNode } from "react";
import { Err, Suggestions, type JsonSchema } from "../../components";
import { call, useAction, useCall } from "../../lib";

/** Pieces the settings tabs share: installed module types and write-only secrets. */

export interface ModuleType {
  kind: "connector" | "worker" | "provider";
  name: string;
  title: string;
  description?: string;
  role?: "triage" | "builder" | "outlet" | "monitor";
  /** Worker modules: config keys that hold prompts (with history, or read from a file). */
  prompts?: string[];
  secrets: string[];
  secretHelp?: Record<string, string>;
  schema: JsonSchema | null;
}
export interface FolderModule {
  name: string;
  hash: string;
  trusted: boolean;
  loaded: boolean;
  provides: string[];
  error?: string;
}
export interface ModuleList {
  modules: { kind: string; name: string; title: string; from: string }[];
  types: ModuleType[];
  folder: FolderModule[];
  dir: string;
}

/** module.list (it rescans the modules folder, so it loads when a tab opens, not on a timer). */
export const useModules = () => useCall<ModuleList>("module.list", {}, []);

export type Scope = "connector" | "worker" | "provider";

/**
 * Secrets for one connector, worker or provider. Values are write-only: the engine only ever
 * returns names, and the inputs are password fields that clear once saved.
 */
export function Secrets({ scope, id, names, help = {}, onSaved }: { scope: Scope; id: string; names: string[]; help?: Record<string, string>; onSaved?(): void }) {
  const saved = useCall<string[]>("secret.list", { scope, id }, []);
  const [extra, setExtra] = useState("");
  const have = new Set((saved.data ?? []).map((n) => n.split(":").slice(2).join(":")));
  const all = [...new Set([...names, ...have])];
  return (
    <div className="secrets">
      <h3>Secrets</h3>
      <p className="dim small">Stored encrypted by Windows. They are never shown again; type a new value to replace one.</p>
      <Err error={saved.error} />
      {all.map((n) => (
        <div key={n}>
          <SecretRow scope={scope} id={id} name={n} set={have.has(n)} onDone={() => (void saved.reload(), onSaved?.())} />
          {help[n] && <p className="dim small" style={{ margin: "2px 0 8px" }}>{help[n]}</p>}
        </div>
      ))}
      <div className="row">
        <input placeholder="Another secret's name" aria-label="Secret name" value={extra} onChange={(e) => setExtra(e.target.value.trim())} />
        {extra && <SecretRow scope={scope} id={id} name={extra} set={false} onDone={() => (setExtra(""), void saved.reload())} />}
      </div>
    </div>
  );
}

function SecretRow({ scope, id, name, set, onDone }: { scope: Scope; id: string; name: string; set: boolean; onDone(): void }) {
  const [value, setValue] = useState("");
  const act = useAction();
  return (
    <div className="row">
      <span className="mono" style={{ minWidth: 120 }}>
        {name}
      </span>
      <span className={set ? "badge ok" : "badge amber"}>{set ? "set" : "not set"}</span>
      <input type="password" autoComplete="off" aria-label={`New value for ${name}`} placeholder={set ? "Replace…" : "Value"} value={value} onChange={(e) => setValue(e.target.value)} />
      <button
        disabled={!value || act.busy}
        onClick={() =>
          void act.run(() => call("secret.set", { scope, id, name, value }), "Saved.").then((r) => {
            setValue("");
            if (r) onDone();
          })
        }
      >
        Save
      </button>
      {set && (
        <button className="ghost" disabled={act.busy} onClick={() => void act.run(() => call("secret.delete", { scope, id, name })).then((r) => r && onDone())}>
          Delete
        </button>
      )}
      <Err error={act.error} />
    </div>
  );
}

/** A two-pane layout: the list on the left, the editor on the right. */
export function Split({ list, children }: { list: ReactNode; children: ReactNode }) {
  return (
    <div className="split">
      <div className="split-list">{list}</div>
      <div className="split-main">{children}</div>
    </div>
  );
}

export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "new";

/** A fresh id that isn't taken yet. */
export function freeId(base: string, taken: string[]) {
  let id = slug(base);
  for (let i = 2; taken.includes(id); i++) id = `${slug(base)}-${i}`;
  return id;
}

export interface SlackChannel {
  id: string;
  name: string;
  member: boolean;
  private: boolean;
}

/**
 * Offers a Slack connector's channels, by name, to the channel fields inside (`suggest:
 * "slackChannel"`), so nobody has to look up C0123ABCD ids. Other connectors, and a Slack connector
 * whose bot token isn't saved yet, just render their fields.
 */
export function SlackChannels({ connector, type, reload = 0, children }: { connector: string | null; type?: string; reload?: number; children: ReactNode }) {
  const on = !!connector && type === "slack";
  const list = useCall<SlackChannel[]>(on ? "slack.channels" : null, { id: connector, reload }, ["config.changed"]);
  const outer = useContext(Suggestions);
  const value = useMemo(
    () =>
      on && list.data
        ? {
            ...outer,
            slackChannel: [...list.data]
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((c) => ({ value: c.id, label: `${c.private ? "🔒 " : "#"}${c.name}${c.member ? "" : " (invite the bot to read it)"}` })),
          }
        : outer,
    [on, list.data, outer],
  );
  return <Suggestions.Provider value={value}>{children}</Suggestions.Provider>;
}
