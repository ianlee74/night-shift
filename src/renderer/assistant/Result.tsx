import { useState, type ReactNode } from "react";
import { when } from "../lib";

/** An engine command's answer, as a table where it is a list. */

const MAX_ROWS = 50;

const MAX_COLS = 7;

const isPlain = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v);

const isTime = (k: string, v: unknown) => typeof v === "number" && v > 1e11 && v < 1e13 && /(^at$|At$|_at$|Since$|^until$|^from$|^to$)/.test(k);

function cell(k: string, v: unknown): ReactNode {
  if (v === null || v === undefined || v === "") return <span className="dim">–</span>;
  if (isTime(k, v)) return when(v as number);
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "object") {
    const s = JSON.stringify(v);
    return (
      <span className="mono small" title={s.length > 160 ? s.slice(0, 2000) : undefined}>
        {s.length > 160 ? `${s.slice(0, 160)}…` : s}
      </span>
    );
  }
  const s = String(v);
  return s.length > 240 ? <span title={s.slice(0, 2000)}>{s.slice(0, 240)}…</span> : s;
}

/** A command's result, readably: a table for a list, name and value lines for an object. */
export function Result({ value, columns }: { value: unknown; columns?: string[] }) {
  let body: ReactNode;
  if (value === null || value === undefined) body = <div>Done.</div>;
  else if (Array.isArray(value)) {
    if (!value.length) body = <div className="dim">Nothing to list.</div>;
    else if (value.every((r) => r && typeof r === "object" && !Array.isArray(r))) {
      const rows = value as Record<string, unknown>[];
      const seen = [...new Set(rows.slice(0, 20).flatMap((r) => Object.keys(r)))];
      const wanted = columns?.filter((c) => seen.includes(c)) ?? [];
      const cols = (wanted.length ? wanted : seen.filter((k) => rows.slice(0, 20).some((r) => r[k] !== null && r[k] !== undefined && isPlain(r[k])))).slice(0, MAX_COLS);
      const shown = cols.length ? cols : seen.slice(0, MAX_COLS);
      body = (
        <>
          <div className="as-scroll">
            <table className="list as-table">
              <thead>
                <tr>
                  {shown.map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, MAX_ROWS).map((r, i) => (
                  <tr key={i}>
                    {shown.map((c) => (
                      <td key={c}>{cell(c, r[c])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(rows.length > MAX_ROWS || shown.length < seen.length) && (
            <div className="small dim">
              {rows.length > MAX_ROWS ? `The first ${MAX_ROWS} of ${rows.length} rows. ` : ""}
              {shown.length < seen.length ? "More fields are in the raw JSON." : ""}
            </div>
          )}
        </>
      );
    } else
      body = (
        <ul className="as-list">
          {value.slice(0, MAX_ROWS).map((v, i) => (
            <li key={i}>{cell("", v)}</li>
          ))}
        </ul>
      );
  } else if (typeof value === "object") {
    const pairs = Object.entries(value as Record<string, unknown>);
    body = pairs.length ? (
      <dl className="kv as-kv">
        {pairs.map(([k, v]) => (
          <div key={k} className="as-pair">
            <dt className="dim">{k}</dt>
            <dd>
              {Array.isArray(v) && v.length > 0 && v.every(isPlain) ? (
                <ul className="as-list">
                  {v.slice(0, 20).map((x, i) => (
                    <li key={i}>{cell(k, x)}</li>
                  ))}
                </ul>
              ) : (
                cell(k, v)
              )}
            </dd>
          </div>
        ))}
      </dl>
    ) : (
      <div>Done.</div>
    );
  } else body = <div className="as-wrap">{String(value)}</div>;
  return (
    <>
      {body}
      <Raw value={value} />
    </>
  );
}

/** The raw JSON, one click away. */
export function Raw({ value }: { value: unknown }) {
  const [open, setOpen] = useState(false);
  if (value === null || value === undefined) return null;
  const json = open ? JSON.stringify(value, null, 2) : "";
  return (
    <div>
      <button className="link small" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid="assistant-raw">
        {open ? "Hide raw JSON" : "Raw JSON"}
      </button>
      {open && <pre className="code as-code">{json.length > 200_000 ? `${json.slice(0, 200_000)}\n… (cut)` : json}</pre>}
    </div>
  );
}
