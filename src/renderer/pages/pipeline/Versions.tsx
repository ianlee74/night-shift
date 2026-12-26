import { useState } from "react";
import { Err, Loading, Modal } from "../../components";
import { call, money, useAction, useCall, when } from "../../lib";
import { lineDiff } from "../../../shared/diff";
import type { CompareColumn, VersionRow } from "./types";

const HOW: Record<string, string> = { save: "Saved", import: "Imported", bump: "Raised", restore: "Restored", run: "Started a run", migrated: "From before versions", describe: "Descriptions by AI", upgrade: "Upgraded" };
/** Finer than ms(): versions are compared on it, so 61 s and 89 s must not read the same. */
const secs = (v: number) => (v >= 60_000 ? `${(v / 60_000).toFixed(1)} min` : `${(v / 1000).toFixed(1)} s`);

/** A pipeline's versions: raise, view, restore and compare. */
export function Versions({ id, name, dirty, onClose }: { id: string; name: string; dirty: boolean; onClose(): void }) {
  const list = useCall<VersionRow[]>("pipeline.versions", { id }, ["config.changed"]);
  const act = useAction();
  const restore = useAction();
  const [note, setNote] = useState("");
  const [view, setView] = useState<{ label: string; diff: { op: string; line: string }[] } | null>(null);
  const [confirm, setConfirm] = useState<VersionRow | null>(null);
  const [ticked, setTicked] = useState<number[]>([]);
  const [by, setBy] = useState<"" | "build" | "minor" | "major">("");
  const [result, setResult] = useState<CompareColumn[] | null>(null);
  const rows = list.data ?? [];
  const cur = rows[0];

  const show = (v: VersionRow) =>
    void act
      .run(() => Promise.all([call<{ yaml: string }>("pipeline.version", { id, version: v.version }), call<{ yaml: string }>("pipeline.version", { id, version: cur!.version })]))
      .then((r) => r && setView({ label: v.label, diff: lineDiff(r[0].yaml, r[1].yaml) }));
  const compare = () =>
    void act
      .run(() => call<{ columns: CompareColumn[] }>("pipeline.compare", { id, ...(by ? { by } : {}), ...(!by && ticked.length ? { versions: ticked } : {}) }))
      .then((r) => r && setResult(r.columns));
  const canCompare = by !== "" || (ticked.length >= 2 && ticked.length <= 6);

  return (
    <Modal title={`${name}: versions`} onClose={onClose} wide>
      <div data-testid="versions">
        {!list.data ? (
          list.error ? <Err error={list.error} /> : <Loading />
        ) : (
          <>
            <p data-testid="versions-current">
              Current: {cur?.label ?? "none yet"} · Next save: {cur ? `${cur.major}.${cur.minor}.${cur.version + 1}` : "1.0.1"}
            </p>
            <div className="row">
              <input placeholder="Note (optional)" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note" />
              {(["minor", "major"] as const).map((part) => (
                <button key={part} disabled={act.busy || !cur} onClick={() => void act.run(() => call("pipeline.version-raise", { id, part, note })).then((r) => r && (setNote(""), void list.reload()))} data-testid={`raise-${part}`}>
                  Raise {part}
                </button>
              ))}
            </div>
            <Err error={act.error} />
            {act.done && <p className="ok small">{act.done}</p>}
            <table className="vs-table">
              <thead>
                <tr>
                  <th />
                  <th>Version</th>
                  <th>Saved</th>
                  <th>How</th>
                  <th>Note</th>
                  <th>Items</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((v) => (
                  <tr key={v.version} data-testid={`version-${v.label}`}>
                    <td>
                      <input type="checkbox" aria-label={`Compare ${v.label}`} checked={ticked.includes(v.version)} onChange={(e) => setTicked(e.target.checked ? [...ticked, v.version] : ticked.filter((x) => x !== v.version))} />
                    </td>
                    <td>
                      {v.label} {v.current && <span className="dim small">current</span>}
                    </td>
                    <td title={new Date(v.at).toLocaleString()}>{when(v.at)}</td>
                    <td>{HOW[v.source] ?? v.source}</td>
                    <td>{v.note}</td>
                    <td>{v.items}</td>
                    <td>
                      <button className="ghost" disabled={act.busy} onClick={() => show(v)}>
                        View
                      </button>
                      {!v.current && (
                        <button className="ghost" disabled={dirty} title={dirty ? "Save or discard your changes first" : ""} onClick={() => (restore.setError(null), setConfirm(v))}>
                          Restore…
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="row">
              <label className="small">
                Group by{" "}
                <select value={by} onChange={(e) => setBy(e.target.value as typeof by)} aria-label="Group by">
                  <option value="">Ticked rows</option>
                  <option value="build">Build</option>
                  <option value="minor">Minor</option>
                  <option value="major">Major</option>
                </select>
              </label>
              <button disabled={!canCompare || act.busy} onClick={compare} data-testid="compare">
                Compare
              </button>
              <span className="dim small">Tick 2 to 6 rows, or pick a grouping.</span>
            </div>
          </>
        )}
        {result && <CompareTable columns={result} />}
        {view && (
          <Modal title={`${view.label} against the current version`} onClose={() => setView(null)} wide>
            <pre className="vs-diff">
              {view.diff.map((d, i) => (
                <div key={i} className={d.op === "+" ? "ok" : d.op === "-" ? "bad" : "dim"}>
                  {d.op} {d.line}
                </div>
              ))}
            </pre>
          </Modal>
        )}
        {confirm && (
          <Modal title={`Restore ${confirm.label}?`} onClose={() => setConfirm(null)}>
            <p>Saves version {confirm.label}'s settings as a new build. Items already running keep the version they started with.</p>
            <Err error={restore.error} />
            <div className="row">
              <span className="grow" />
              <button onClick={() => setConfirm(null)}>Cancel</button>
              <button
                className="primary"
                disabled={restore.busy}
                onClick={() =>
                  void restore
                    .run(() => call<{ label: string; stopped: boolean }>("pipeline.restore", { id, version: confirm.version }))
                    .then((r) => {
                      if (!r) return;
                      act.setError(null);
                      act.setDone(r.stopped ? `Restored as ${r.label}. It has problems to fix, so it was stopped.` : `Restored as ${r.label}.`);
                      setConfirm(null);
                      void list.reload();
                    })
                }
                data-testid="confirm-restore"
              >
                Restore
              </button>
            </div>
          </Modal>
        )}
      </div>
    </Modal>
  );
}

function CompareTable({ columns }: { columns: CompareColumn[] }) {
  const dash = (c: CompareColumn, f: (c: CompareColumn) => string) => (c.items.finished ? f(c) : "—");
  const figures: [string, (c: CompareColumn) => string][] = [
    ["Items finished", (c) => String(c.items.finished)],
    ["Done", (c) => String(c.items.done)],
    ["Failed", (c) => String(c.items.failed)],
    ["Success rate", (c) => `${Math.round((c.items.successRate ?? 0) * 100)}%`],
    ["Cost per item (average)", (c) => money(c.items.avgUsd)],
    ["Cost per item (p90)", (c) => money(c.items.p90Usd)],
    ["Cost (total)", (c) => money(c.items.totalUsd)],
    ["Run time per item (average)", (c) => secs(c.items.avgRunMs)],
    ["Run time per item (p90)", (c) => secs(c.items.p90RunMs)],
    ["Wall time (average)", (c) => secs(c.items.avgWallMs)],
    ["First item", (c) => (c.items.first ? when(c.items.first) : "—")],
    ["Last item", (c) => (c.items.last ? when(c.items.last) : "—")],
  ];
  const steps = [...new Set(columns.flatMap((c) => Object.keys(c.steps)))];
  return (
    <table className="vs-table" data-testid="compare-result">
      <thead>
        <tr>
          <th />
          {columns.map((c) => (
            <th key={c.key}>{c.label}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {figures.map(([label, f]) => (
          <tr key={label}>
            <td>{label}</td>
            {columns.map((c) => (
              <td key={c.key}>{label === "First item" || label === "Last item" ? f(c) : dash(c, f)}</td>
            ))}
          </tr>
        ))}
        {steps.map((s) => (
          <tr key={`step-${s}`}>
            <td>Step {s}: runs · avg time · avg cost · errors</td>
            {columns.map((c) => {
              const x = c.steps[s];
              return <td key={c.key}>{x ? `${x.runs} · ${secs(x.avgMs)} · ${money(x.avgUsd)} · ${x.errors}` : "—"}</td>;
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
