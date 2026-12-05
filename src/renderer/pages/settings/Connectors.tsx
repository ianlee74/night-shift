import { useEffect, useState } from "react";
import { Empty, Err, Field, Loading, Modal, SchemaForm, Toggle } from "../../components";
import { call, cls, copy, useAction, useCall } from "../../lib";
import { ConnectorIcon } from "./ConnectorIcon";
import { freeId, Secrets, SlackChannels, Split, useModules, type ModuleType } from "./shared";

/**
 * Connectors: a gallery of installed types, a form from each type's JSON Schema, write-only
 * secrets, Test, and the tools it offers. Slack shows its app manifest and the setup steps, and
 * offers its channels by name once the bot token is saved.
 */

export interface Connector {
  id: string;
  name: string;
  type: string;
  config: unknown;
  enabled: boolean;
}

export function ConnectorsTab({ initial, add }: { initial?: string; add?: string }) {
  const list = useCall<Connector[]>("connector.list", {}, ["config.changed", "app.ready"]);
  const mods = useModules();
  const [sel, setSel] = useState<string | null>(initial ?? null);
  const [draft, setDraft] = useState<Connector | null>(null);
  const [gallery, setGallery] = useState(false);
  // Opened to add a given type (e.g. from Notifications): start its form once the lists are in.
  const [adding, setAdding] = useState(add);
  useEffect(() => {
    const t = adding && (mods.data?.types ?? []).find((x) => x.kind === "connector" && x.name === adding);
    if (!t || !list.data) return;
    setDraft({ id: freeId(t.name, list.data.map((c) => c.id)), name: t.title, type: t.name, config: {}, enabled: true });
    setAdding(undefined);
  }, [adding, mods.data, list.data]);
  if (list.error) return <Err error={list.error} />;
  if (!list.data) return <Loading />;
  const types = (mods.data?.types ?? []).filter((t) => t.kind === "connector");
  const current = draft ?? list.data.find((c) => c.id === sel) ?? null;
  return (
    <Split
      list={
        <>
          <button className="primary" onClick={() => setGallery(true)}>
            Add connector…
          </button>
          <ul className="pick-list">
            {list.data.map((c) => (
              <li key={c.id}>
                <button className={cls("pick", "pick-icon", c.id === current?.id && !draft && "on", !c.enabled && "off")} onClick={() => (setDraft(null), setSel(c.id))}>
                  <span className="connector-badge">
                    <ConnectorIcon type={c.type} />
                  </span>
                  <span className="pick-text">
                    <b>{c.name}</b>
                    <span className="dim small">
                      {c.type}
                      {c.enabled ? "" : " · off"}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      }
    >
      {current ? (
        <ConnectorEditor
          key={draft ? `new:${draft.id}` : current.id}
          c={current}
          isNew={!!draft}
          type={types.find((t) => t.name === current.type)}
          onSaved={(id) => {
            setDraft(null);
            setSel(id);
            void list.reload();
          }}
          onRemoved={() => {
            setSel(null);
            void list.reload();
          }}
          onCancel={() => setDraft(null)}
        />
      ) : (
        <Empty>Choose a connector, or add one. A connector is a place work comes from or goes to: a tracker, a chat, a folder, a web service.</Empty>
      )}
      {gallery && (
        <Modal title="Add a connector" onClose={() => setGallery(false)} wide>
          <Err error={mods.error} />
          <div className="gallery">
            {types.map((t) => (
              <button
                key={t.name}
                className="tile"
                onClick={() => {
                  setDraft({ id: freeId(t.name, list.data!.map((c) => c.id)), name: t.title, type: t.name, config: {}, enabled: true });
                  setGallery(false);
                }}
              >
                <span className="tile-head">
                  <span className="connector-badge">
                    <ConnectorIcon type={t.name} size={20} />
                  </span>
                  <b>{t.title}</b>
                </span>
                <span className="dim small">{t.description ?? t.name}</span>
              </button>
            ))}
          </div>
        </Modal>
      )}
    </Split>
  );
}

function ConnectorEditor({ c, isNew, type, onSaved, onRemoved, onCancel }: { c: Connector; isNew: boolean; type?: ModuleType; onSaved(id: string): void; onRemoved(): void; onCancel(): void }) {
  const [v, setV] = useState(c);
  const act = useAction();
  const test = useAction();
  const [tools, setTools] = useState<{ name: string; access: string; description?: string }[] | null>(null);
  const [confirm, setConfirm] = useState(false);
  // Bumped when a secret is saved, so the Slack channel list is read again with the new token.
  const [secretsSaved, setSecretsSaved] = useState(0);
  // Connectors that can carry notices (a `send` write tool) get a button that posts a real test message.
  const [canSend, setCanSend] = useState(false);
  useEffect(() => setV(c), [c]);
  useEffect(() => {
    if (isNew || !c.enabled) return setCanSend(false);
    let live = true;
    call<{ name: string; access: string }[]>("connector.tools", { id: c.id })
      .then((ts) => live && setCanSend(ts.some((t) => t.name === "send" && t.access === "write")))
      .catch(() => live && setCanSend(false));
    return () => {
      live = false;
    };
  }, [c.id, c.enabled, isNew]);
  const dirty = isNew || JSON.stringify(v) !== JSON.stringify(c);
  return (
    <div className="stack">
      <section className="card">
        <div className="row">
          <span className="connector-badge">
            <ConnectorIcon type={c.type} size={20} />
          </span>
          <h2 style={{ margin: 0 }}>{isNew ? `New ${type?.title ?? c.type} connector` : c.name}</h2>
          <span className="badge">{c.type}</span>
          <span className="grow" />
          {isNew ? (
            <button onClick={onCancel}>Cancel</button>
          ) : (
            <button className="danger" onClick={() => setConfirm(true)}>
              Remove…
            </button>
          )}
          <button className="primary" disabled={!dirty || act.busy} onClick={() => void act.run(() => call<Connector>("connector.put", { config: v }), "Saved.").then((r) => r && onSaved(r.id))}>
            Save
          </button>
        </div>
        <Err error={act.error} />
        {act.done && !dirty && <p className="ok-text small">{act.done}</p>}
        {type?.description && <p className="dim">{type.description}</p>}
        {!type && <p className="warn-box">The "{c.type}" connector type isn't installed (a folder module that isn't trusted yet?).</p>}
        <div className="row">
          <Field label="Id">
            <input value={v.id} disabled={!isNew} onChange={(e) => setV({ ...v, id: e.target.value })} />
          </Field>
          <Field label="Name">
            <input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
          </Field>
          <Toggle on={v.enabled} onChange={(on) => setV({ ...v, enabled: on })} label="Enabled" />
        </div>
        <SlackChannels connector={isNew ? null : c.id} type={c.type} reload={secretsSaved}>
          <SchemaForm schema={type?.schema} value={v.config} onChange={(config) => setV({ ...v, config })} />
        </SlackChannels>
      </section>

      {!isNew && (
        <section className="card">
          {type && <Secrets scope="connector" id={c.id} names={type.secrets} help={type.secretHelp} onSaved={() => setSecretsSaved((n) => n + 1)} />}
          <div className="row" style={{ marginTop: 12 }}>
            <button disabled={test.busy} onClick={() => void test.run(() => call<{ ok: boolean; detail?: string }>("connector.test", { id: c.id }), (r) => (r.ok ? `Works. ${r.detail ?? ""}` : `Not working: ${r.detail ?? ""}`))}>
              {test.busy ? "Testing…" : "Test"}
            </button>
            {canSend && (
              <button
                disabled={test.busy}
                title="Posts a short test message through this connector, so you can see it arrive."
                onClick={() => void test.run(() => call("notifications.test", { connector: c.id }), "Works. Sent a test message: check that it arrived.")}
              >
                Send a test message
              </button>
            )}
            <button onClick={() => void test.run(() => call<typeof tools>("connector.tools", { id: c.id })).then((r) => r && setTools(r))}>Show tools</button>
            {test.done && <span className={test.done.startsWith("Works") ? "ok-text" : "bad"}>{test.done}</span>}
          </div>
          <Err error={test.error} />
          {tools && (
            <table className="list">
              <thead>
                <tr>
                  <th>Tool</th>
                  <th>Access</th>
                  <th>What it does</th>
                </tr>
              </thead>
              <tbody>
                {tools.map((t) => (
                  <tr key={t.name}>
                    <td className="mono">{t.name}</td>
                    <td>
                      <span className={cls("badge", t.access === "write" && "amber")}>{t.access}</span>
                    </td>
                    <td className="small">{t.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {c.type === "slack" && <SlackSetup id={c.id} />}

      {confirm && (
        <Modal title={`Remove ${c.name}?`} onClose={() => setConfirm(false)}>
          <p>Pipelines and workers that use it will stop working until you choose another connector. Its secrets stay saved until you delete them.</p>
          <div className="row">
            <span className="grow" />
            <button onClick={() => setConfirm(false)}>Keep it</button>
            <button className="primary" onClick={() => void act.run(() => call("connector.remove", { id: c.id })).then((r) => (setConfirm(false), r && onRemoved()))}>
              Remove
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/**
 * Setting up the Slack app. Posting notices needs only a bot token; watching channels also wants the
 * app token for live updates. A connector a pipeline already watches starts on the full steps.
 */
function SlackSetup({ id }: { id: string }) {
  const pipelines = useCall<{ intake?: { connector: string }[] }[]>("pipeline.list", {}, []);
  const watched = !!pipelines.data?.some((p) => p.intake?.some((x) => x.connector === id));
  const [picked, setMode] = useState<"notices" | "full" | null>(null);
  const mode = picked ?? (watched ? "full" : "notices");
  const [name, setName] = useState("Night Shift");
  const [search, setSearch] = useState(false);
  const m = useCall<unknown>("slack.manifest", { name, search, mode }, []);
  const [copied, setCopied] = useState(false);
  const text = m.data ? JSON.stringify(m.data, null, 2) : "";
  return (
    <section className="card">
      <h2>Set up the Slack app</h2>
      <div className="row" role="radiogroup" aria-label="What this connector does">
        <label>
          <input type="radio" name={`slack-mode-${id}`} checked={mode === "notices"} onChange={() => setMode("notices")} /> Post notices only
        </label>
        <label>
          <input type="radio" name={`slack-mode-${id}`} checked={mode === "full"} onChange={() => setMode("full")} /> Watch channels and reply
        </label>
      </div>
      <p className="dim small">
        {mode === "notices"
          ? "Night Shift posts to a channel. You need one token; no live connection to set up."
          : "Night Shift also reads channels, threads and DMs to start work, and replies in threads."}{" "}
        You can switch later: paste the other manifest into your app's App Manifest page and reinstall it.
      </p>
      <ol className="small">
        <li>
          Open <span className="mono">api.slack.com/apps</span>, choose <b>Create New App → From a manifest</b>, pick your workspace, and paste the manifest below.
        </li>
        <li>Install the app to the workspace, then copy its Bot User OAuth Token (xoxb-…) into the botToken secret above and save it. (The secrets appear once this connector is saved.)</li>
        {mode === "notices" ? (
          <>
            <li>Pick the Notices channel above (the list fills in once the token is saved) and save. Public channels need no invite; for a private one, invite the app first (in Slack: /invite @{name || "the app"}).</li>
            <li>Press Send a test message. Leave appToken and userToken empty.</li>
          </>
        ) : (
          <>
            <li>For live updates, under Basic Information → App-Level Tokens make a token with connections:write and paste it (xapp-…) into appToken. Without it, Night Shift still checks the watched channels on each poll.</li>
            {search && <li>For message search, paste the User OAuth Token (xoxp-…) into userToken.</li>}
            <li>Invite the app to each channel it should read (in Slack: /invite @{name || "the app"}), pick those channels in the pipeline's Watch step, then press Test.</li>
          </>
        )}
      </ol>
      <div className="row">
        <Field label="App name">
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {mode === "full" && <Toggle on={search} onChange={setSearch} label="Include message search" />}
        <span className="grow" />
        <button disabled={!text} onClick={() => void copy(text).then((ok) => setCopied(ok))}>
          {copied ? "Copied" : "Copy manifest"}
        </button>
      </div>
      <Err error={m.error} />
      <pre className="raw" data-testid="slack-manifest">
        {text}
      </pre>
    </section>
  );
}
