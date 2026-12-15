import { useEffect, useMemo, useRef, useState } from "react";
import { call, useCall } from "../../lib";
import { SuggestInput } from "../../components";
import {
  conditionsFor,
  condDef,
  isAdvanced,
  joinList,
  parseSearch,
  sentence,
  splitList,
  writeSearch,
  type Cond,
  type CondDef,
  type Host,
  type Kind,
  type Scope,
  type Search,
  type State,
} from "../../../shared/github-search";
import "./pipeline.css";

/**
 * A code host trigger's search (GitHub, Azure DevOps), built as a sentence: "open issues in the project's repos, labelled
 * bug, with no one assigned". Each underlined part opens its editor; "+ Add a condition" lists every
 * GitHub search option by group. The query GitHub gets is shown underneath and can be typed by
 * hand; what the designer can't show stays as typed. "Matches now" asks GitHub what it would take.
 */

type Part = { kind: "kind" } | { kind: "state" } | { kind: "where" } | { kind: "words" } | { kind: "cond"; i: number };

interface Preview {
  count: number;
  skipped?: number;
  items: { ref: string; title: string; url: string | null; data: { labels?: string[]; kind?: string } | null; wouldDo?: "take" | "skip" | "ask"; because?: string }[];
}

const GROUPS = ["Labels", "People", "Planning", "Pull requests", "Dates", "Activity", "Text", "More"] as const;

export function GitHubSearch(props: { value: string; onChange(q: string): void; connector: string; pipeline: string; edit: boolean; itemData?: Record<string, string> | null; host?: Host; /** The trigger's setting for items by people who can't write to the repo. */ untrusted?: "skip" | "ask" | "take"; /** The query's other settings (e.g. a WIQL condition), sent with Matches now. */ rest?: Record<string, unknown> }) {
  const host: Host = props.host ?? "github";
  const ado = host === "azure-devops";
  const advanced = isAdvanced(props.value);
  const s = useMemo(() => parseSearch(props.value), [props.value]);
  const [open, setOpen] = useState<Part | null>(null);
  const [menu, setMenu] = useState(false);
  const [text, setText] = useState<string | null>(advanced ? props.value : null);
  const put = (next: Search) => props.onChange(writeSearch(next));
  const p = sentence(s, host);
  const same = (a: Part | null, b: Part) => !!a && a.kind === b.kind && (a.kind !== "cond" || (b.kind === "cond" && a.i === b.i));
  const fill = (part: Part, label: string, key?: string) => (
    <button
      key={key}
      type="button"
      className={`gs-fill${same(open, part) ? " on" : ""}`}
      disabled={!props.edit}
      onClick={() => {
        setMenu(false);
        setOpen(same(open, part) ? null : part);
      }}
    >
      {label}
    </button>
  );
  const add = (d: CondDef) => {
    const conds = [...s.conds, { id: d.id, value: d.fixed ? "" : (d.start ?? "") }];
    put({ ...s, conds, ...(d.pr && s.kind === "issue" ? { kind: "pr" as Kind } : {}) });
    setMenu(false);
    setOpen(d.input === "none" && !d.negatable ? null : { kind: "cond", i: conds.length - 1 });
  };

  return (
    <div className="gs" data-testid="github-search">
      <h4 className="gs-head">Take in</h4>
      {text === null && !advanced ? (
        <>
          <p className="gs-sentence">
            {fill({ kind: "state" }, p.state)} {fill({ kind: "kind" }, p.kind)} {fill({ kind: "where" }, p.where)}
            {p.conds.map((c, i) => (
              <span key={i}>
                , {fill({ kind: "cond", i }, c)}
              </span>
            ))}
            {p.words ? <>, {fill({ kind: "words" }, p.words)}</> : null}
          </p>
          {open && (
            <div className="gs-editor">
              <PartEditor part={open} s={s} put={put} host={host} connector={props.connector} pipeline={props.pipeline} onClose={() => setOpen(null)} onRemove={(i) => (put({ ...s, conds: s.conds.filter((_, j) => j !== i) }), setOpen(null))} />
            </div>
          )}
          {props.edit && (
            <div className="gs-add">
              <button type="button" className="link" onClick={() => (setOpen(null), setMenu(!menu))} aria-expanded={menu} data-testid="gs-add">
                + Add a condition
              </button>
              {!s.words && (
                <button type="button" className="link" onClick={() => setOpen({ kind: "words" })}>
                  + Words to look for
                </button>
              )}
              {menu && (
                <div className="gs-menu" role="menu">
                  {GROUPS.map((g) => {
                    const ds = conditionsFor(host).filter((d) => d.group === g && !(d.pr && s.kind === "issue" && g !== "Pull requests"));
                    if (!ds.length) return null;
                    return (
                      <div key={g} className="gs-menu-group">
                        <div className="gs-menu-head">{g === "Pull requests" && s.kind === "issue" ? "Pull requests (switches to pull requests)" : g}</div>
                        {ds.map((d) => (
                          <button type="button" role="menuitem" key={d.id} className="gs-menu-item" onClick={() => add(d)}>
                            <span>{d.label}</span>
                            <span className="mono dim">
                              {d.q}:{d.fixed ?? ""}
                            </span>
                          </button>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        <p className="small dim">
          {advanced ? "This search uses AND, OR, NOT or brackets, so it's edited as text." : "Editing the search as text. Done reads it back into the sentence; anything it can't show is kept as typed."}
        </p>
      )}

      <div className="gs-query">
        <div className="gs-row">
          <h4 className="gs-head">{ado ? "Search" : "GitHub search"}</h4>
          <span className="grow" />
          {props.edit &&
            (text === null ? (
              <button type="button" className="link small" onClick={() => setText(props.value)}>
                Edit as text
              </button>
            ) : (
              <button type="button" className="link small" onClick={() => (props.onChange(text.trim()), setText(isAdvanced(text) ? text : null))}>
                Done
              </button>
            ))}
        </div>
        {text === null ? (
          <div className="gs-term mono">{props.value.trim() || writeSearch(s)}</div>
        ) : (
          <textarea className="mono" rows={3} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => props.onChange(text.trim())} aria-label={ado ? "Search" : "GitHub search"} data-testid="gs-text" />
        )}
        <span className="small dim">
          {ado ? (
            <>
              GitHub's search language, turned into a WIQL query for work items (labels are tags) and filters for pull requests before each check. <span className="mono">@today-14d</span> becomes a date. With no repo, it looks in the
              projects of the pipeline's project's repos.
            </>
          ) : (
            <>
              <span className="mono">@today-14d</span>, <span className="mono">type:any</span> and <span className="mono">state:any</span> are Night Shift's own: they become dates and GitHub's search before each check. With no repo, org or user, it
              looks in the project's repos.
            </>
          )}
        </span>
      </div>

      <Matches query={props.value} rest={props.rest} connector={props.connector} pipeline={props.pipeline} untrusted={props.untrusted} auto={props.edit} />

      {props.itemData && (
        <details className="gs-fields">
          <summary className="small">What each item brings for later steps</summary>
          <dl>
            <dt className="mono">{"{{title}}"}, {"{{body}}"}, {"{{url}}"}, {"{{ref}}"}</dt>
            <dd className="dim small">The {ado ? "work item" : "issue"} or pull request itself.</dd>
            {Object.entries(props.itemData).map(([k, v]) => (
              <div key={k}>
                <dt className="mono">data.{k}</dt>
                <dd className="dim small">{v}</dd>
              </div>
            ))}
          </dl>
          <span className="small dim">
            One trigger can take everything in and a Decide step can sort it: a rule like <span className="mono">data.labels contains 'confirm-intent'</span>. Labels are as they were when the item was taken in; read the issue again (<span className="mono">get_issue</span>) for later changes.
          </span>
        </details>
      )}
    </div>
  );
}

function Matches(props: { query: string; rest?: Record<string, unknown>; connector: string; pipeline: string; untrusted?: "skip" | "ask" | "take"; auto: boolean }) {
  const [res, setRes] = useState<Preview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const run = () => {
    const n = ++seq.current;
    setBusy(true);
    call<Preview>("trigger.preview", { connector: props.connector, pipeline: props.pipeline, query: { ...props.rest, search: props.query }, untrusted: props.untrusted, limit: 5 })
      .then((r) => n === seq.current && (setRes(r), setErr(null)))
      .catch((e: Error) => n === seq.current && (setErr(e.message), setRes(null)))
      .finally(() => n === seq.current && setBusy(false));
  };
  // GitHub allows about 30 searches a minute, shared with the running triggers: only while editing,
  // and once typing stops. Otherwise it waits for Preview.
  useEffect(() => {
    if (!props.auto) return;
    const t = setTimeout(run, 1500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.query, JSON.stringify(props.rest ?? {}), props.connector, props.pipeline, props.untrusted]);
  return (
    <div className="gs-matches" data-testid="gs-matches">
      <div className="gs-row">
        <h4 className="gs-head">Matches now</h4>
        {res && <span className="mono small ok-text">{res.count === 1 ? "1 item" : `${res.count} items`}</span>}
        {busy && <span className="small dim">checking…</span>}
        <span className="grow" />
        <button type="button" className="link small" onClick={run} disabled={busy}>
          {res || err ? "Preview again" : "Preview"}
        </button>
      </div>
      {err && <p className="bad small">{err}</p>}
      {res?.items.map((i) => (
        <div key={i.ref} className="gs-match">
          <span className="mono dim small">{i.ref.replace(/^[^/]+\//, "")}</span>
          <span className="gs-match-title">{i.title}</span>
          {i.wouldDo && i.wouldDo !== "take" && (
            <span className="small bad" title={i.because} data-testid="gs-match-trust">
              {i.wouldDo === "skip" ? "skipped" : "asks you first"}: {i.because}
            </span>
          )}
          <span className="gs-labels">
            {(i.data?.labels ?? []).slice(0, 3).map((l) => (
              <span key={l} className="gs-label">
                {l}
              </span>
            ))}
          </span>
        </div>
      ))}
      {res && res.count > res.items.length && <span className="small dim">{res.count - res.items.length} more.</span>}
      {res && <span className="small dim">A preview: nothing is taken in. Check now takes work in.</span>}
    </div>
  );
}

function PartEditor(props: { part: Part; s: Search; put(s: Search): void; host: Host; connector: string; pipeline: string; onClose(): void; onRemove(i: number): void }) {
  const { part, s, put } = props;
  if (part.kind === "kind")
    return (
      <Seg<Kind>
        label="Take in"
        value={s.kind}
        options={[
          ["issue", "Issues"],
          ["pr", "Pull requests"],
          ["any", "Both"],
        ]}
        onChange={(kind) => put({ ...s, kind, state: kind === "issue" && (s.state === "merged" || s.state === "unmerged") ? "closed" : s.state })}
      />
    );
  if (part.kind === "state") {
    const opts: [State, string][] = [
      ["open", "Open"],
      ["closed", "Closed"],
      ...(s.kind === "pr" ? ([["merged", "Merged"], ["unmerged", "Closed unmerged"]] as [State, string][]) : []),
      ["any", "All"],
    ];
    return <Seg<State> label="Which" value={s.state} options={opts} onChange={(state) => put({ ...s, state })} />;
  }
  if (part.kind === "where") return <WhereEditor s={s} put={put} host={props.host} />;
  if (part.kind === "words")
    return (
      <div className="gs-ed">
        <label className="gs-ed-label">
          Words to look for
          <input value={s.words} placeholder={'crash "save file"'} onChange={(e) => put({ ...s, words: e.target.value })} autoFocus />
        </label>
        <span className="small dim">In the title, body and comments unless you add "Look for the words only in…". Put a phrase in quotes.</span>
      </div>
    );
  const c = s.conds[part.i];
  const def = c && condDef(c.id);
  if (!c || !def) return null;
  const set = (patch: Partial<Cond>) => put({ ...s, conds: s.conds.map((x, j) => (j === part.i ? { ...x, ...patch } : x)) });
  return (
    <div className="gs-ed">
      <div className="gs-row">
        <strong className="small">{def.label}</strong>
        <span className="grow" />
        {def.negatable && (
          <label className="small gs-not">
            <input type="checkbox" checked={!!c.neg} onChange={(e) => set({ neg: e.target.checked || undefined })} /> Not
          </label>
        )}
      </div>
      <ValueEditor def={def} value={c.value} onChange={(value) => set({ value })} connector={props.connector} pipeline={props.pipeline} />
      {def.hint && <span className="small dim">{def.hint}</span>}
      <div className="gs-row">
        <button type="button" className="link small" onClick={props.onClose}>
          Done
        </button>
        <span className="grow" />
        <button type="button" className="link small bad" onClick={() => props.onRemove(part.i)}>
          Remove
        </button>
      </div>
    </div>
  );
}

function Seg<T extends string>(props: { label: string; value: T; options: [T, string][]; onChange(v: T): void }) {
  return (
    <div className="gs-seg" role="radiogroup" aria-label={props.label}>
      {props.options.map(([v, l]) => (
        <button key={v} type="button" role="radio" aria-checked={props.value === v} onClick={() => props.onChange(v)}>
          {l}
        </button>
      ))}
    </div>
  );
}

function WhereEditor({ s, put, host }: { s: Search; put(s: Search): void; host: Host }) {
  const ado = host === "azure-devops";
  const set = (where: Scope[]) => put({ ...s, where });
  return (
    <div className="gs-ed">
      {s.where.map((w, i) => (
        <div key={i} className="gs-row">
          <select aria-label="Where" value={w.type} onChange={(e) => set(s.where.map((x, j) => (j === i ? { ...x, type: e.target.value as Scope["type"] } : x)))}>
            <option value="repo">Repo</option>
            {!ado && <option value="org">Organization</option>}
            {!ado && <option value="user">User's repos</option>}
          </select>
          <input className="mono grow" value={w.value} placeholder={w.type === "repo" ? (ado ? "project/repo" : "owner/name") : "name"} onChange={(e) => set(s.where.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
          <button type="button" className="ghost small" aria-label="Remove" onClick={() => set(s.where.filter((_, j) => j !== i))}>
            ×
          </button>
        </div>
      ))}
      <button type="button" className="link small" style={{ alignSelf: "start" }} onClick={() => set([...s.where, { type: "repo", value: "" }])}>
        {ado ? "+ Repo" : "+ Repo, organization or user"}
      </button>
      <span className="small dim">None: the pipeline's project's repos. In a project, only its repos are ever taken in.</span>
    </div>
  );
}

function ValueEditor(props: { def: CondDef; value: string; onChange(v: string): void; connector: string; pipeline: string }) {
  const { def, value, onChange } = props;
  switch (def.input) {
    case "none":
      return null;
    case "labels":
      return <LabelsEditor value={value} onChange={onChange} connector={props.connector} pipeline={props.pipeline} />;
    case "choice":
      return (
        <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={def.label}>
          {Object.entries(def.choices ?? {}).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      );
    case "number":
      return <NumberEditor value={value} onChange={onChange} />;
    case "date":
      return <DateEditor value={value} onChange={onChange} />;
    default:
      return <input className="mono" value={value} placeholder={def.input === "user" ? "login, or @me" : ""} onChange={(e) => onChange(e.target.value)} aria-label={def.label} autoFocus />;
  }
}

function LabelsEditor(props: { value: string; onChange(v: string): void; connector: string; pipeline: string }) {
  const labels = splitList(props.value);
  const [text, setText] = useState("");
  const known = useCall<{ name: string }[]>("connector.read", { id: props.connector, tool: "list_labels", input: {}, pipeline: props.pipeline }, []);
  const add = (l: string) => {
    const v = l.trim();
    if (v && !labels.includes(v)) props.onChange(joinList([...labels, v]));
    setText("");
  };
  const offer = (known.data ?? []).map((l) => l.name).filter((n) => !labels.includes(n));
  return (
    <div className="gs-ed">
      <div className="gs-row gs-chips">
        {labels.map((l) => (
          <span key={l} className="gs-label">
            {l}
            <button type="button" className="gs-x" aria-label={`Remove ${l}`} onClick={() => props.onChange(joinList(labels.filter((x) => x !== l)))}>
              ×
            </button>
          </span>
        ))}
        <SuggestInput
          offers={offer.map((n) => ({ value: n }))}
          onPick={add}
          value={text}
          placeholder="Add a label"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              add(text);
            }
          }}
          onBlur={() => text && add(text)}
          aria-label="Add a label"
          autoFocus
        />
      </div>
      {offer.length > 0 && (
        <span className="small dim">
          From the repo:{" "}
          {offer.slice(0, 8).map((n, i) => (
            <span key={n}>
              {i ? " · " : ""}
              <button type="button" className="link small" onClick={() => add(n)}>
                {n}
              </button>
            </span>
          ))}
        </span>
      )}
    </div>
  );
}

const OPS = [
  [">", "more than"],
  [">=", "at least"],
  ["<", "fewer than"],
  ["<=", "at most"],
  ["", "exactly"],
] as const;

function NumberEditor({ value, onChange }: { value: string; onChange(v: string): void }) {
  const m = value.match(/^(>=|<=|>|<)?(\d*)$/);
  const op = m?.[1] ?? "";
  const n = m?.[2] ?? "";
  return (
    <div className="gs-row">
      <select aria-label="Compare" value={op} onChange={(e) => onChange(`${e.target.value}${n}`)}>
        {OPS.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      <input type="number" min={0} value={n} onChange={(e) => onChange(`${op}${e.target.value}`)} aria-label="Number" style={{ width: 90 }} />
    </div>
  );
}

type DateMode = "last" | "ago" | "since" | "before" | "between";

function DateEditor({ value, onChange }: { value: string; onChange(v: string): void }) {
  let m: RegExpMatchArray | null;
  let mode: DateMode = "last";
  let n = "7";
  let unit = "d";
  let a = "";
  let b = "";
  if ((m = value.match(/^>=?@today-(\d+)([dw])$/))) [mode, n, unit] = ["last", m[1]!, m[2]!];
  else if ((m = value.match(/^<=?@today-(\d+)([dw])$/))) [mode, n, unit] = ["ago", m[1]!, m[2]!];
  else if ((m = value.match(/^>=?(\d{4}-\d{2}-\d{2})$/))) [mode, a] = ["since", m[1]!];
  else if ((m = value.match(/^<=?(\d{4}-\d{2}-\d{2})$/))) [mode, a] = ["before", m[1]!];
  else if ((m = value.match(/^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/))) [mode, a, b] = ["between", m[1]!, m[2]!];
  const write = (o: { mode?: DateMode; n?: string; unit?: string; a?: string; b?: string }) => {
    const x = { mode, n, unit, a, b, ...o };
    if (x.mode === "last") onChange(`>=@today-${x.n || 1}${x.unit}`);
    else if (x.mode === "ago") onChange(`<@today-${x.n || 1}${x.unit}`);
    else if (x.mode === "since") onChange(`>=${x.a}`);
    else if (x.mode === "before") onChange(`<${x.a}`);
    else onChange(`${x.a}..${x.b}`);
  };
  return (
    <div className="gs-row">
      <select aria-label="When" value={mode} onChange={(e) => write({ mode: e.target.value as DateMode })}>
        <option value="last">in the last</option>
        <option value="ago">more than … ago</option>
        <option value="since">since</option>
        <option value="before">before</option>
        <option value="between">between</option>
      </select>
      {mode === "last" || mode === "ago" ? (
        <>
          <input type="number" min={1} value={n} onChange={(e) => write({ n: e.target.value })} aria-label="How many" style={{ width: 70 }} />
          <select aria-label="Unit" value={unit} onChange={(e) => write({ unit: e.target.value })}>
            <option value="d">days</option>
            <option value="w">weeks</option>
          </select>
        </>
      ) : (
        <>
          <input type="date" value={a} onChange={(e) => write({ a: e.target.value })} aria-label="Date" />
          {mode === "between" && <input type="date" value={b} onChange={(e) => write({ b: e.target.value })} aria-label="Until" />}
        </>
      )}
    </div>
  );
}
