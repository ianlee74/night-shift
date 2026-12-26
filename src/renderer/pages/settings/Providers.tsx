import { useEffect, useState } from "react";
import { ConfirmDialog, ConflictNote, Empty, Err, Field, FormProblems, Loading, ModelChoices, SchemaForm, StatusText, useFormProblems, type ModelInfoLite, type ModelsByProvider } from "../../components";
import { useDraft } from "../../draft";
import { call, cls, LIVE, money, useAction, useCall } from "../../lib";
import { leaving, useUnsaved } from "../../unsaved";
import { usedBy, useAiData, type Routing } from "./Ai";
import { day, modelRows, refreshNote } from "./models-view";
import { ProviderIcon } from "./ProviderIcon";
import { UsageLimits, useLimits } from "../../LimitsMeter";
import { mainWindows } from "../../../shared/limits";
import { freeId, Secrets, Split, useModules, type ModuleType } from "./shared";
import "./settings.css";
import "./wizard/wizard.css";

/**
 * Settings → AI → Accounts & models: the AI services (providers), a gallery of types to add, each
 * one's sign-in, settings and secrets, its status (checked when you press it, since it can use
 * quota), and its models: whether each is offered, what it can do, its price, and which jobs use it.
 */

interface Provider {
  id: string;
  name: string;
  type: string;
  config: unknown;
  isDefault: boolean;
}
interface Status {
  ok: boolean;
  detail?: string;
  pausedUntil?: string;
}
interface Problem {
  key: string;
  text: string;
}
type Today = Record<string, { usd: number; held: { code: string; text: string } | null }>;

const CAPS = ["agent", "ask", "decide", "vision", "image-generation", "long-context", "fast", "cheap"] as const;
const PRICE_KEYS = [
  { k: "input", label: "In" },
  { k: "output", label: "Out" },
  { k: "cacheRead", label: "Cache read" },
  { k: "cacheWrite", label: "Cache write" },
  { k: "image", label: "Image" },
] as const;
type PriceKey = (typeof PRICE_KEYS)[number]["k"];

export function AccountsView({ initial }: { initial?: string }) {
  const list = useCall<Provider[]>("provider.list", {}, ["config.changed", "app.ready"]);
  const problems = useCall<Problem[]>("engine.attention", {}, [...LIVE, "provider.signed-out"]);
  const today = useCall<Today>("provider.today", {}, [...LIVE, "provider.signed-out"]);
  const limits = useLimits();
  const mods = useModules();
  const ai = useAiData();
  const [sel, setSel] = useState<string | null>(initial ?? null);
  const [draft, setDraft] = useState<Provider | null>(null);
  const [adding, setAdding] = useState(false);
  // A failed reload never takes the editor, and what was typed in it, off the screen.
  if (list.error && !list.data) return <Err error={list.error} />;
  if (!list.data) return <Loading />;
  const types = (mods.data?.types ?? []).filter((t) => t.kind === "provider");
  const current = draft ?? list.data.find((p) => p.id === sel) ?? list.data[0] ?? null;
  const problemOf = (id: string) => (problems.data ?? []).find((p) => p.key === `provider:${id}` || p.key === `limit:${id}`)?.text;
  const line = (p: Provider) => {
    const t = today.data?.[p.id];
    if (t?.held) return { text: t.held.code === "usage_limit" ? "Paused: usage limit" : t.held.code === "budget" ? "Over its budget" : "Signed out", bad: true };
    const m = limits.data?.[p.id];
    const w = m && m.kind === "subscription" ? mainWindows(m) : null;
    const pct = (x?: { usedPct?: number }) => (x?.usedPct !== undefined ? `${x.usedPct}%` : null);
    const lim = [pct(w?.five) && `5h ${pct(w?.five)}`, pct(w?.week) && `wk ${pct(w?.week)}`].filter(Boolean).join(" · ");
    const cw = m?.kind === "prepaid" ? m.windows.find((x) => x.kind === "credit") : undefined;
    const credit = cw ? (cw.state === "limited" ? "credit used up" : `${money(cw.remainingUsd ?? 0)} left`) : "";
    return { text: `${p.type}${lim ? ` · ${lim}` : ""}${credit ? ` · ${credit}` : ""}${t?.usd ? ` · ${money(t.usd)} today` : ""}`, bad: false };
  };

  if (adding) {
    return (
      <section className="card conn-gallery" data-testid="provider-gallery">
        <div className="conn-gallery-head">
          <nav className="wiz-crumbs small dim" aria-label="Where you are">
            <button className="link" onClick={() => setAdding(false)}>
              Accounts &amp; models
            </button>
            <span aria-hidden="true"> › </span>
            <span>Add</span>
          </nav>
          <h2>Which AI service should pipelines use?</h2>
          <p className="dim">Pick one to set it up. You can add several, then choose which one each job uses (Per job), and which one stands in when another hits a limit.</p>
        </div>
        <Err error={mods.error} />
        {!mods.data && !mods.error && <p className="dim">Loading…</p>}
        <div className="gallery">
          {types.map((t) => (
            <button
              key={t.name}
              className="tile"
              data-testid={`provider-gallery-${t.name}`}
              onClick={() => {
                setDraft({ id: freeId(t.name, list.data!.map((p) => p.id)), name: t.title, type: t.name, config: {}, isDefault: !list.data!.length });
                setAdding(false);
              }}
            >
              <span className="tile-head">
                <span className="connector-badge">
                  <ProviderIcon type={t.name} size={20} />
                </span>
                <b>{t.title}</b>
              </span>
              <span className="dim small">{t.description ?? t.name}</span>
              <span className="tile-foot small">
                <span className="grow" />
                <span className="tile-go">Set up</span>
              </span>
            </button>
          ))}
        </div>
      </section>
    );
  }

  return (
    <Split
      list={
        <>
          <button className="primary" onClick={() => leaving(() => setAdding(true))} data-testid="provider-add">
            Add account…
          </button>
          <ul className="pick-list">
            {draft && (
              <li>
                <button className="pick pick-icon on">
                  <span className="connector-badge">
                    <ProviderIcon type={draft.type} />
                  </span>
                  <span className="pick-text">
                    <b>{draft.name || "New account"}</b>
                    <span className="dim small">{draft.type} · not saved</span>
                  </span>
                </button>
              </li>
            )}
            {list.data.map((p) => {
              const l = line(p);
              return (
                <li key={p.id}>
                  <button className={cls("pick", "pick-icon", p.id === current?.id && !draft && "on")} onClick={() => (draft || p.id !== current?.id) && leaving(() => (setDraft(null), setSel(p.id)))} data-testid={`provider-${p.id}`}>
                    <span className="connector-badge">
                      <ProviderIcon type={p.type} />
                    </span>
                    <span className="pick-text">
                      <b>{p.name}</b>
                      <span className={cls("small", l.bad ? "warn-text" : "dim")}>{l.text}</span>
                    </span>
                    {problemOf(p.id) && <span className="badge red">problem</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      }
    >
      {current ? (
        <ProviderEditor
          key={draft ? `new:${draft.id}` : current.id}
          p={current}
          isNew={!!draft}
          problem={problemOf(current.id)}
          type={types.find((t) => t.name === current.type)}
          models={ai.models.data}
          routing={ai.routing.data}
          reloadModels={() => ai.reload()}
          setModels={(m) => ai.models.setData(m)}
          onSaved={(id) => {
            setDraft(null);
            setSel(id);
            void list.reload();
            ai.reload();
          }}
          onRemoved={() => {
            setSel(null);
            void list.reload();
            ai.reload();
          }}
          onCancel={() => setDraft(null)}
        />
      ) : (
        <Empty>Add an account: the AI services pipeline steps use (a subscription sign-in or an API key).</Empty>
      )}
    </Split>
  );
}

function ProviderEditor({
  p,
  isNew,
  type,
  problem,
  models,
  routing,
  reloadModels,
  setModels,
  onSaved,
  onRemoved,
  onCancel,
}: {
  p: Provider;
  isNew: boolean;
  type?: ModuleType;
  problem?: string;
  models: ModelsByProvider | null;
  routing: Routing | null;
  reloadModels(): void;
  setModels(m: ModelsByProvider): void;
  onSaved(id: string): void;
  onRemoved(): void;
  onCancel(): void;
}) {
  const edit = useDraft<Provider>(p, { key: `provider:${p.id}`, label: `the settings of ${p.name}` });
  const { value: v, set: setV } = edit;
  useUnsaved(`provider-new:${p.id}`, isNew, `the new account ${v.name}`);
  const problems = useFormProblems();
  const act = useAction();
  const save = async () => {
    const r = await act.attempt(() => call<Provider>("provider.put", { config: v }), "Saved.");
    if (!r.ok) return;
    edit.accept(v, r.value);
    onSaved(r.value.id);
  };
  const remove = async () => {
    const r = await act.attempt(() => call("provider.remove", { id: p.id }));
    if (r.ok) onRemoved();
  };
  const check = useAction();
  const refresh = useAction();
  const [status, setStatus] = useState<Status | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [openFamilies, setOpenFamilies] = useState<Set<string>>(new Set());
  const toggleFamily = (f: string) => setOpenFamilies((s) => (s.has(f) ? new Set([...s].filter((x) => x !== f)) : new Set([...s, f])));
  const hasProgram = p.type === "codex" || p.type === "claude-code";
  const [cli, setCli] = useState<{ file: string; version: string | null } | null>(null);
  useEffect(() => {
    if (isNew || !hasProgram || refresh.busy || check.busy) return;
    let active = true;
    setCli(null);
    call<{ file: string; version: string | null }>("provider.program", { name: p.id }).then(
      result => { if (active) setCli(result); },
      () => { if (active) setCli({ file: "", version: null }); },
    );
    return () => { active = false; };
  }, [isNew, p.id, p.type, JSON.stringify(p.config), refresh.busy, check.busy]);
  const listed = models?.[p.id];
  const own = { models: isNew ? [] : (listed?.models ?? []), empty: isNew ? "save the account to list its models" : !models ? "loading its models…" : listed?.error ? "its models can't be listed" : "it lists no models" };
  const dirty = isNew || edit.dirty;
  return (
    <div className="stack">
      <section className="card">
        <div className="row">
          <span className="connector-badge">
            <ProviderIcon type={p.type} size={20} />
          </span>
          <h2 style={{ margin: 0 }}>{isNew ? `New ${type?.title ?? p.type}` : p.name}</h2>
          <span className="badge mono">{p.type}</span>
          <span className="grow" />
          {isNew ? (
            <button onClick={onCancel}>Cancel</button>
          ) : (
            <button className="danger" onClick={() => setConfirm(true)}>
              Remove…
            </button>
          )}
          <button className="primary" disabled={!dirty || edit.conflict || problems.list.length > 0 || act.busy} title={problems.list[0]} onClick={() => void save()}>
            Save
          </button>
        </div>
        {type?.description && <p className="dim">{type.description}</p>}
        {!isNew && hasProgram && (
          <div className="small" style={{ overflowWrap: "anywhere" }}>
            <strong>{p.type === "codex" ? "Codex CLI" : "Claude Code"}</strong> {cli ? cli.version?.replace(/\s*\(Claude Code\)\s*$/i, "") ?? "Version unavailable" : "Detecting..."}
            {cli?.file && <div className="mono dim">{cli.file}</div>}
          </div>
        )}
        <Err error={confirm ? null : act.error} />
        <ConflictNote what={p.name} draft={edit} />
        <StatusText text={dirty ? null : act.done} />
        {problem && <p className="bad-box">{problem}</p>}
        {!type && <p className="warn-box">The "{p.type}" provider type isn't installed.</p>}
        {!isNew && (
          <>
          <div className="row">
            <button disabled={check.busy} onClick={() => void check.attempt(() => call<Record<string, Status>>("provider.status", { name: p.id })).then((r) => r.ok && setStatus(r.value[p.id] ?? null))}>
              Check sign-in
            </button>
            <button
              disabled={check.busy}
              title="Asks one tiny question; uses a little of your quota."
              onClick={() =>
                void check.run(
                  () => call<{ status: Status; answer: unknown }>("provider.test", { name: p.id }),
                  (r) => {
                    setStatus(r.status);
                    return r.answer ? "It answered the test question." : "";
                  },
                )
              }
            >
              {check.busy ? "Testing…" : "Test (asks one question)"}
            </button>
            <button disabled={check.busy} onClick={() => void check.run(() => call("provider.clear-pause", { name: p.id }), "Pause cleared.")}>
              Clear usage-limit pause
            </button>
          </div>
          <p className="dim small">When it hits a usage limit or a budget, each job moves to the next step of its chain (Per job), or waits until it resets.</p>
          <Err error={check.error} />
          {status && (
            <p role="status" className={status.ok ? "ok-text" : "bad"}>
              {status.ok ? "Signed in and working." : "Not working."} {status.detail}
              {status.pausedUntil ? ` Paused until ${new Date(status.pausedUntil).toLocaleString()}.` : ""}
            </p>
          )}
          <StatusText text={check.done} stay />
          </>
        )}
      </section>
      {!isNew && <UsageLimits id={p.id} />}
      {!isNew && (
        <section className="card" data-testid={`models-${p.id}`}>
          <div className="row">
            <h2 style={{ margin: 0 }}>Models</h2>
            <span className="grow" />
            <button
              disabled={refresh.busy}
              title="Lists its models again and reads their prices from the vendor's price page."
              onClick={() => {
                const started = Date.now();
                void refresh.attempt(() => call<ModelsByProvider>("models.list", { provider: p.id, refresh: true }), (r) => refreshNote(r[p.id], started, p.name)).then((r) => r.ok && models && setModels({ ...models, ...r.value }));
              }}
            >
              {refresh.busy ? "Loading…" : `Refresh from ${p.name}`}
            </button>
          </div>
          <p className="dim small">
            Turn a model off to stop it being offered anywhere. Prices are dollars per million tokens (per image for images), read from the vendor's price page when you refresh; a model without one records its calls as "cost unknown". Open a model to correct what it can do or its price. A name like <span className="mono">opus</span> follows the newest version: show its versions to see or pick a fixed one.
          </p>
          <Err error={refresh.error} />
          <StatusText text={refresh.done} stay />
          <Err error={listed?.error} />
          {!models ? (
            <Loading />
          ) : !own.models.length ? (
            <p className="dim small">{listed?.error ? "" : "It lists no models. Its own default model (above) is used."}</p>
          ) : (
            <table className="list models-table">
              <thead>
                <tr>
                  <th>Offer</th>
                  <th>Model</th>
                  <th>Can do</th>
                  <th>Price</th>
                  <th>Used by</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {modelRows(own.models)
                  // A family's versions show only while it's open.
                  .filter((row) => row.kind !== "model" || !row.version || openFamilies.has(row.version))
                  .map((row) =>
                  row.kind === "model" ? (
                    <ModelRow key={row.m.id} provider={p.id} m={row.m} version={row.version} pointedBy={row.pointedBy} used={usedBy(routing?.chains, routing?.routing, p.id, row.m)} onSaved={reloadModels} />
                  ) : (
                    <tr key={`versions-${row.family}`} className="model-versions-toggle">
                      <td />
                      <td colSpan={5}>
                        <button className="ghost small" aria-expanded={openFamilies.has(row.family)} onClick={() => toggleFamily(row.family)}>
                          {openFamilies.has(row.family) ? "Hide" : "Show"} {row.count} {row.count === 1 ? "version" : "versions"} of {row.family}
                        </button>
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          )}
        </section>
      )}
      <section className="card">
        <h2>Settings</h2>
        <div className="row">
          <Field label="Id">
            <input className="mono" value={v.id} disabled={!isNew} onChange={(e) => setV({ ...v, id: e.target.value })} />
          </Field>
          <Field label="Name">
            <input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
          </Field>
        </div>
        {/* Its own default-model settings only show when it lists no models to pick from in Per job. */}
        <ModelChoices.Provider value={{ ...own, hide: own.models.length > 0 }}>
          <FormProblems.Provider value={problems.report}>
            <SchemaForm schema={type?.schema} value={v.config} onChange={(config) => setV((x) => ({ ...x, config }))} />
          </FormProblems.Provider>
        </ModelChoices.Provider>
      </section>
      {type && type.secrets.length > 0 && (
        <section className="card">
          {isNew ? (
            <>
              <h2>Secrets</h2>
              <p className="dim">Save first, then set {type.secrets.join(" and ")} here.</p>
            </>
          ) : (
            <Secrets scope="provider" id={p.id} names={type.secrets} help={type.secretHelp} />
          )}
        </section>
      )}
      {confirm && (
        <ConfirmDialog title={`Remove ${p.name}?`} confirm="Remove" keep="Keep it" busy={act.busy} error={act.error} onConfirm={() => void remove()} onClose={() => setConfirm(false)}>
          <p>Its steps are taken out of every job's chain; a job left with none uses Most work's chain again.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}


const tokensShort = (n: number) => (n >= 1_000_000 ? `${n / 1_000_000}M` : n >= 1000 ? `${n / 1000}K` : String(n));

/** A rate per million tokens; 0 is "free" (TypeSafe's output tokens). */
const rate = (v: number | undefined) => (v === 0 ? "free" : money(v ?? 0));

const priceText = (m: ModelInfoLite) => {
  const pr = m.price ?? {};
  if (typeof pr.input === "number" || typeof pr.output === "number") return `${rate(pr.input)} / ${rate(pr.output)}`;
  if (typeof pr.image === "number") return `${money(pr.image)} an image`;
  return null;
};

const priceSource = (m: ModelInfoLite) =>
  m.priceFrom === "owner"
    ? "set by you"
    : m.priceFrom === "vendor"
      ? `vendor's price page, ${day(m.priceAt)}`
      : m.priceFrom === "earlier"
        ? `vendor's price page, ${day(m.priceAt)} (not readable since)`
        : m.priceFrom === "built-in"
          ? "Night Shift's copy (the vendor's page couldn't be read)"
          : null;

/** The edit fields: base rates, image, and the long-context rates ("lc." keys). */
const LC_KEYS = [
  { k: "above", label: "Prompt over (tokens)" },
  { k: "input", label: "In" },
  { k: "output", label: "Out" },
  { k: "cacheRead", label: "Cache read" },
  { k: "cacheWrite", label: "Cache write" },
] as const;
const str = (v: number | undefined) => (v !== undefined ? String(v) : "");
function fieldsOf(p: ModelInfoLite["price"]): Record<string, string> {
  const f: Record<string, string> = {};
  for (const { k } of PRICE_KEYS) f[k] = str(p?.[k]);
  for (const { k } of LC_KEYS) f[`lc.${k}`] = str(p?.longContext?.[k]);
  return f;
}
const num = (s: string | undefined) => (s !== undefined && s !== "" && Number.isFinite(Number(s)) && Number(s) >= 0 ? Number(s) : undefined);

function ModelRow({ provider, m, used, version, pointedBy, onSaved }: { provider: string; m: ModelInfoLite; used: string[]; version?: string; pointedBy?: string[]; onSaved(): void }) {
  const act = useAction();
  const [open, setOpen] = useState(false);
  const [price, setPrice] = useState<Record<string, string>>({});
  const reset = () => setPrice(fieldsOf(m.price));
  useEffect(reset, [JSON.stringify(m.price)]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = priceText(m);
  const source = shown ? priceSource(m) : null;
  const lc = m.price?.longContext;
  const dirty = JSON.stringify(price) !== JSON.stringify(fieldsOf(m.price));
  useUnsaved(`price:${provider}:${m.id}`, dirty, `the price of ${m.id}`);
  const tag = (cap: string, on: boolean) => {
    const caps = on ? [...m.capabilities, cap] : m.capabilities.filter((c) => c !== cap);
    void act.attempt(() => call("models.tag", { provider, model: m.id, capabilities: caps })).then((r) => r.ok && onSaved());
  };
  const savePrice = () => {
    const p: Partial<Record<PriceKey, number>> & { longContext?: Record<string, number> } = {};
    for (const { k } of PRICE_KEYS) if (num(price[k]) !== undefined) p[k] = num(price[k]);
    const above = num(price["lc.above"]);
    const rates = Object.fromEntries(LC_KEYS.filter(({ k }) => k !== "above" && num(price[`lc.${k}`]) !== undefined).map(({ k }) => [k, num(price[`lc.${k}`])!]));
    if (above && Object.keys(rates).length) p.longContext = { above, ...rates };
    void act.attempt(() => call("models.price", { provider, model: m.id, price: Object.keys(p).length ? p : null })).then((r) => r.ok && onSaved());
  };
  return (
    <>
      <tr className={cls(m.hidden && "dim", version && "model-version")} data-testid={`model-${m.id}`}>
        <td>
          <label className="toggle" title={m.hidden ? "Not offered in model lists" : "Offered in model lists"}>
            <input type="checkbox" aria-label={`Offer ${m.id}`} checked={!m.hidden} disabled={act.busy} onChange={(e) => void act.attempt(() => call("models.offer", { provider, model: m.id, offered: e.target.checked })).then((r) => r.ok && onSaved())} />
          </label>
        </td>
        <td>
          <div className="mono">
            {m.id}
            {pointedBy?.map((a) => (
              <span key={a} className="badge" title={`${a} uses this version now`}>
                {a} now
              </span>
            ))}
          </div>
          {m.title && m.title !== m.id && <div className="dim small">{m.title}</div>}
          {m.aliasOf && <div className="dim small">Follows the newest; now {m.aliasOf}</div>}
        </td>
        <td>
          <span className="caps-chips">
            {m.capabilities.map((c) => (
              <span key={c} className="badge">
                {c}
              </span>
            ))}
          </span>
        </td>
        <td>
          {shown ?? <span className="badge amber">cost unknown</span>}
          {lc && (
            <div className="small">
              over {tokensShort(lc.above)}: {rate(lc.input ?? m.price?.input)} / {rate(lc.output ?? m.price?.output)}
            </div>
          )}
          {source && <div className="dim small">{source}</div>}
        </td>
        <td className="small">
          {used.length ? used.join(", ") : <span className="dim">—</span>}
          {m.hidden && used.length > 0 && <div className="warn-text small">Off, but still in a chain</div>}
        </td>
        <td>
          <button className="ghost small" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Close" : "Edit"}
          </button>
        </td>
      </tr>
      {open && (
        <tr className="model-edit">
          <td />
          <td colSpan={5}>
            <div className="stack">
              <div className="row">
                <span className="dim small">Can do</span>
                <div className="caps">
                  {CAPS.map((c) => (
                    <label key={c}>
                      <input type="checkbox" checked={m.capabilities.includes(c)} disabled={act.busy} onChange={(e) => tag(c, e.target.checked)} /> {c}
                    </label>
                  ))}
                </div>
                <button className="ghost small" disabled={act.busy} onClick={() => void act.attempt(() => call("models.tag", { provider, model: m.id, capabilities: null })).then((r) => r.ok && onSaved())}>
                  Use the vendor's tags
                </button>
              </div>
              <div className="row">
                {PRICE_KEYS.map(({ k, label }) => (
                  <label key={k} className="small">
                    {label}
                    <br />
                    <input type="number" min={0} step="any" aria-label={`${label} price for ${m.id}`} value={price[k] ?? ""} onChange={(e) => setPrice({ ...price, [k]: e.target.value })} />
                  </label>
                ))}
              </div>
              <div className="row">
                <span className="dim small" title="Higher rates for a question whose prompt is longer than this. Agent runs are priced at the rates above.">
                  Long prompts
                </span>
                {LC_KEYS.map(({ k, label }) => (
                  <label key={k} className="small">
                    {label}
                    <br />
                    <input type="number" min={0} step="any" aria-label={`Long-prompt ${label} for ${m.id}`} value={price[`lc.${k}`] ?? ""} onChange={(e) => setPrice({ ...price, [`lc.${k}`]: e.target.value })} />
                  </label>
                ))}
              </div>
              <div className="row">
                <button disabled={!dirty || act.busy} onClick={savePrice}>
                  Save price
                </button>
                {m.priceFrom === "owner" && (
                  <button className="ghost small" disabled={act.busy} title="Drops your price; the vendor's (from the last refresh) is used." onClick={() => void act.attempt(() => call("models.price", { provider, model: m.id, price: null })).then((r) => r.ok && onSaved())}>
                    Use the vendor's price
                  </button>
                )}
              </div>
              <Err error={act.error} />
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
