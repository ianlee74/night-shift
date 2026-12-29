import { useContext, useMemo, useState, type ReactNode } from "react";
import { ConfirmDialog, Err, Field, SettingChoices, StatusText, Suggestions, type JsonSchema, type SettingChoiceSet } from "../../components";
import { applies } from "../../../shared/form";
import { freeId, slug } from "../../../shared/ids";
import { call, useAction, useCall } from "../../lib";
import { clearUnsaved, useUnsaved } from "../../unsaved";
import { discordChannelOffers, slackChannelOffers, type DiscordChannel, type SlackChannel } from "./slack-channels";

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
  /** Secrets used only with some settings (see the SDK's `secretWhen`). */
  secretWhen?: Record<string, Record<string, unknown>>;
  schema: JsonSchema | null;
  /** A code host (GitHub, Azure DevOps): its repos can be a project's repos. */
  codeHost?: CodeHostInfo | null;
}
/** How a code host writes its repos (see the SDK's `codeHost`). */
export interface CodeHostInfo {
  repoHint: string;
  repoPattern: string;
  issueNoun: string;
}
export interface FolderModule {
  name: string;
  hash: string;
  trusted: boolean;
  loaded: boolean;
  provides: string[];
  /** You trusted it, but it provides a connector or provider, which runs inside the app: that needs its own OK. */
  needsFull?: boolean;
  /** The contents it is running now, when they're not the ones in the folder (it was changed since you trusted it). */
  running?: string;
  /** What its package.json asks for (nightShift.permissions). */
  permissions?: { network: string[]; read: string[]; write: string[] };
  /** "sandboxed": functions only, run apart from the app. "full": a connector or provider, run inside it. */
  access?: "sandboxed" | "full";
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
/**
 * A connector's or provider's secrets. With `when` (and the settings), a secret used only with
 * some settings is listed only then; one already saved stays listed, marked as not in use.
 */
export function Secrets({
  scope,
  id,
  names,
  help = {},
  when = {},
  config,
  schema,
  onSaved,
}: {
  scope: Scope;
  id: string;
  names: string[];
  help?: Record<string, string>;
  when?: Record<string, Record<string, unknown>>;
  config?: unknown;
  schema?: JsonSchema | null;
  onSaved?(): void;
}) {
  const saved = useCall<string[]>("secret.list", { scope, id }, []);
  const [extra, setExtra] = useState("");
  const have = new Set((saved.data ?? []).map((n) => n.split(":").slice(2).join(":")));
  const used = (n: string) => applies(when[n], config, schema);
  const all = [...new Set([...names.filter(used), ...have])];
  return (
    <div className="secrets">
      <h3>Secrets</h3>
      <p className="dim small">Stored encrypted by Windows. They are never shown again; type a new value to replace one.</p>
      <Err error={saved.error} />
      {all.map((n) => (
        <div key={n}>
          <SecretRow scope={scope} id={id} name={n} set={have.has(n)} onDone={() => (void saved.reload(), onSaved?.())} />
          {used(n) ? help[n] && <p className="dim small" style={{ margin: "2px 0 8px" }}>{help[n]}</p> : <p className="dim small" style={{ margin: "2px 0 8px" }}>Not used with these settings. Delete it if you no longer need it.</p>}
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
  const [deleting, setDeleting] = useState(false);
  // A typed secret exists only in the box until it's saved.
  useUnsaved(`secret:${scope}:${id}:${name}`, value !== "", `a new value for the secret ${name}`);
  const save = async () => {
    const r = await act.attempt(() => call("secret.set", { scope, id, name, value }), "Saved.");
    // A failed save keeps what was typed: it can't be read back from anywhere.
    if (!r.ok) return;
    clearUnsaved(`secret:${scope}:${id}:${name}`);
    setValue("");
    onDone();
  };
  const remove = async () => {
    const r = await act.attempt(() => call("secret.delete", { scope, id, name }));
    if (!r.ok) return;
    setDeleting(false);
    onDone();
  };
  return (
    <div className="row">
      <span className="mono" style={{ minWidth: 120 }}>
        {name}
      </span>
      <span className={set ? "badge ok" : "badge amber"}>{set ? "set" : "not set"}</span>
      <input type="password" autoComplete="off" aria-label={`New value for ${name}`} placeholder={set ? "Replace…" : "Value"} value={value} onChange={(e) => setValue(e.target.value)} />
      <button
        disabled={!value || act.busy}
        onClick={() => void save()}
      >
        Save
      </button>
      {set && (
        <button className="ghost" disabled={act.busy} onClick={() => setDeleting(true)}>
          Delete…
        </button>
      )}
      <StatusText text={act.done} />
      {deleting && (
        <ConfirmDialog title={`Delete the secret ${name}?`} confirm="Delete" busy={act.busy} error={act.error} onConfirm={() => void remove()} onClose={() => setDeleting(false)} testId="secret-delete">
          <p>It's deleted at once and can't be shown or brought back. What uses it stops working until you save a new value.</p>
        </ConfirmDialog>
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

export { freeId, slug };

export type { SlackChannel };

/**
 * Offers a Slack or Discord connector's channels, by name, to the channel fields inside (`suggest:
 * "slackChannel"`, "discordChannel" or "discordPostChannel"), so nobody has to look up ids. Used by the connector settings
 * and the pipeline editor (trigger queries, action inputs). Other connectors, and one whose bot token
 * isn't saved yet, just render their fields. With `status`, a line after the fields says when the
 * channels are loading, couldn't be listed, or there are none.
 */
export function ChannelOffers({ connector, type, reload = 0, status = false, children }: { connector: string | null; type?: string; reload?: number; status?: boolean; children: ReactNode }) {
  const kind = connector && (type === "slack" || type === "discord") ? type : null;
  const list = useCall<SlackChannel[] | DiscordChannel[]>(kind && `${kind}.channels`, { id: connector, reload }, ["config.changed"], undefined, { keep: connector ?? "" });
  const outer = useContext(Suggestions);
  const value = useMemo(() => {
    if (!kind || !list.data) return outer;
    return kind === "slack" ? { ...outer, slackChannel: slackChannelOffers(list.data as SlackChannel[]) } : { ...outer, discordChannel: discordChannelOffers(list.data as DiscordChannel[]), discordPostChannel: discordChannelOffers(list.data as DiscordChannel[], "post") };
  }, [kind, list.data, outer]);
  let note: ReactNode = null;
  if (status && kind) {
    const none = kind === "slack" ? "Invite it to one in Slack (/invite @<app name>), or type a channel name." : "Add the bot to your Discord server, or type a channel name.";
    const some =
      kind === "slack"
        ? "A private channel shows here once the bot is in it (in Slack: /invite @<app name> in the channel), or once this connection has a user token with groups:read. You can also type its ID, e.g. C0123ABCD."
        : "A private channel shows here once the bot is added to it: in Discord, Edit Channel → Permissions → Add members or roles, choose the bot, and allow View Channel, Send Messages and Read Message History. Then select this step again.";
    if (list.error) note = <p className="field-help">Couldn't list this connection's channels: {list.error}. Type a channel name instead, e.g. #builds.</p>;
    else if (list.loading && !list.data) note = <p className="field-help dim">Loading channels…</p>;
    else if (list.data) note = <p className="field-help dim">{list.data.length ? some : `This connection's bot can't see any channels yet. ${none}`}</p>;
  }
  return (
    <Suggestions.Provider value={value}>
      {children}
      {note}
    </Suggestions.Provider>
  );
}

interface AdoTypes {
  types: { name: string; description: string; projects: string[]; inAll: boolean }[];
  projects: string[];
  skipped: string[];
  truncated: boolean;
}

/**
 * Fills the Azure DevOps "New work item type" dropdown with the types of the organization's
 * projects. Only looks them up once the connector is saved; mount it only where the field is shown.
 */
export function AdoWorkItemTypes({ connector, type, saved, reload = 0, children }: { connector: string | null; type?: string; saved: boolean; reload?: number; children: ReactNode }) {
  const on = !!connector && type === "azure-devops";
  const list = useCall<AdoTypes>(on && saved ? "azure-devops.work-item-types" : null, { id: connector, reload }, ["config.changed"], undefined, { keep: connector ?? "" });
  const outer = useContext(SettingChoices);
  const failed = list.error;
  const d = list.data;
  const value = useMemo(() => {
    if (!on) return outer;
    let set: SettingChoiceSet;
    if (!saved) set = { choices: [], state: "unavailable", note: "Saved connectors list their work item types here." };
    else if (failed) set = { choices: [], state: "error", note: `Couldn't look up work item types: ${failed}. Type one, e.g. Bug.` };
    else if (!d) set = { choices: [], state: "loading" };
    else if (!d.types.length) set = { choices: [], state: "unavailable", note: "No work item types found (no repos in this organization?). Type one, e.g. Bug." };
    else {
      const n = d.projects.length;
      const help = [
        `From the projects of the repos this organization has (${n} project${n === 1 ? "" : "s"}).`,
        d.skipped.length ? `Some projects couldn't be read: ${d.skipped.join(", ")}.` : "",
        d.truncated ? "Only the first 25 projects were checked." : "",
      ]
        .filter(Boolean)
        .join(" ");
      set = {
        state: "ready",
        help,
        choices: d.types.map((t) => ({
          value: t.name,
          label: t.inAll ? t.name : `${t.name} (only in ${t.projects.join(", ")})`,
          hint: t.inAll ? t.description : `only in ${t.projects.join(", ")}`,
          partial: !t.inAll,
        })),
      };
    }
    return { ...outer, adoWorkItemType: set };
  }, [on, saved, failed, d, outer]);
  return <SettingChoices.Provider value={value}>{children}</SettingChoices.Provider>;
}

/**
 * Where a Slack notice goes: the channels Night Shift has been added to, by name. Each notice
 * chooses its own, so one Slack connector can post to many channels. Empty means the connector's
 * default notices channel, if it has one.
 */
export function SlackChannelPick({ connector, value, onChange }: { connector: string; value: string | undefined; onChange(v: string | undefined): void }) {
  const list = useCall<SlackChannel[]>("slack.channels", { id: connector }, ["config.changed"]);
  const joined = (list.data ?? []).filter((c) => c.member).sort((a, b) => a.name.localeCompare(b.name));
  const label = (c: SlackChannel) => `${c.private ? "🔒 " : "#"}${c.name}`;
  return (
    <Field
      label="Channel"
      help={list.error ? "Couldn't list channels: check the Slack connector." : "Only channels Night Shift is in are listed. To add it to one, send /invite @your-app-name in that channel in Slack."}
    >
      <select aria-label="Slack channel" value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">{list.data ? "Choose a channel…" : "Loading channels…"}</option>
        {value && list.data && !joined.some((c) => c.id === value) && <option value={value}>{list.data.find((c) => c.id === value)?.name ?? value} (Night Shift isn't in it)</option>}
        {joined.map((c) => (
          <option key={c.id} value={c.id}>
            {label(c)}
          </option>
        ))}
      </select>
    </Field>
  );
}
