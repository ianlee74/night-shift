import { useCallback, useEffect, useMemo, useState } from "react";
import { Err, Loading, Modal } from "../../components";
import { call, copy, useAction, useCall } from "../../lib";
import { requirementsScript, type RequirementRow } from "../../../shared/requirements-script";
import type { Connector, Pipeline } from "./types";

/**
 * What a pipeline needs set up on its code host (labels, issue types): the check, a script that makes
 * what is missing, and Create for connections that can write. Also the notice after Start and import.
 */

export interface RequirementsResult {
  items: RequirementRow[];
  canCreate: boolean;
}

type Outcome = { result: "created" | "exists" | "failed"; error?: string };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Missing and worth saying so: an Azure DevOps tag that is made on first use isn't. */
export const isMissing = (r: RequirementRow) => r.status === "missing" && !r.madeOnUse;

/** "This pipeline needs 2 labels that owner/repo doesn't have." null when nothing is missing. */
export function missingNotice(items: RequirementRow[]): string | null {
  const missing = items.filter(isMissing);
  if (!missing.length) return null;
  const labels = new Set(missing.filter((r) => r.kind === "label").map((r) => `${r.connector}\u0000${r.repo}\u0000${r.name.toLowerCase()}`)).size;
  const types = new Set(missing.filter((r) => r.kind === "issue-type").map((r) => `${r.connector}\u0000${r.repo}\u0000${r.name.toLowerCase()}`)).size;
  const what = [labels ? plural(labels, "label") : "", types ? plural(types, "issue type") : ""].filter(Boolean).join(" and ");
  const repos = [...new Set(missing.map((r) => r.repo))];
  return `This pipeline needs ${what} that ${repos.length === 1 && repos[0] ? `${repos[0]} doesn't` : "its repos don't"} have.`;
}

const kindName = (r: RequirementRow) => (r.kind === "label" ? (r.host === "azure-devops" ? "Tag" : "Label") : r.host === "azure-devops" ? "Work item type" : "Issue type");
const rowKey = (r: { connector: string; repo: string | null; name: string; kind: string }) => `${r.kind}\u0000${r.connector}\u0000${r.repo ?? ""}\u0000${r.name.toLowerCase()}`;
const ORDER: Record<string, number> = { missing: 0, unknown: 1, unresolved: 2, present: 3 };

function Status({ r, outcome }: { r: RequirementRow; outcome?: Outcome }) {
  if (outcome?.result === "created") return <span className="ok-text">✓ <b>Created</b></span>;
  if (outcome?.result === "exists") return <span className="ok-text">✓ <b>There</b></span>;
  if (outcome?.result === "failed")
    return (
      <span className="bad" title={outcome.error}>
        ✗ <b>Couldn't create</b>
      </span>
    );
  if (r.status === "present")
    return (
      <span className="ok-text">
        ✓ <b>There</b>
      </span>
    );
  if (r.status === "missing") return r.madeOnUse ? <span className="dim">Missing (made on first use)</span> : <span className="bad">✗ <b>Missing</b></span>;
  if (r.status === "unknown") return <span className="warn-text" title={r.error}>? <b>Couldn't check</b></span>;
  return (
    <span className="dim" title={r.unresolved ? `Worked out from each item (${r.unresolved.match(/\{\{[^}]*\}\}/)?.[0] ?? "{{field}}"}), so it can't be checked ahead of time` : "The repo isn't known ahead of time"}>
      ? <b>Can't tell</b>
    </span>
  );
}

/** The pipeline's Setup dialog. */
export function Setup({ p, id, dirty, onClose }: { p: Pipeline; id: string; dirty: boolean; onClose(): void }) {
  const connectors = useCall<Connector[]>("connector.list", {}, ["config.changed"]);
  const [data, setData] = useState<RequirementsResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [confirm, setConfirm] = useState(false);
  const [shell, setShell] = useState<"bash" | "powershell">(window.nightShift?.platform === "win32" ? "powershell" : "bash");
  const [copied, setCopied] = useState(false);
  const act = useAction();

  const args = useMemo(() => (dirty ? { config: p } : { id }), [dirty, p, id]);
  const load = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    call<RequirementsResult>("pipeline.requirements", args).then(
      (r) => live && setData(r),
      (e) => live && setError((e as Error).message),
    );
    return () => {
      live = false;
    };
  }, [tick]); // eslint-disable-line react-hooks/exhaustive-deps

  const nameOf = (c: string) => connectors.data?.find((x) => x.id === c)?.name ?? c;
  const rows = useMemo(() => [...(data?.items ?? [])].sort((a, b) => ORDER[a.status]! - ORDER[b.status]!), [data]);
  const missing = rows.filter(isMissing);
  const script = useMemo(() => requirementsScript(rows, shell), [rows, shell]);
  const makeable = rows.filter((r) => r.kind === "label" && r.host === "github" && r.status === "missing" && r.repo && !r.unresolved);

  const create = () =>
    void act
      .run(() => call<{ results: { connector: string; repo: string; name: string; result: Outcome["result"]; error?: string }[] }>("pipeline.setup", { ...args, labels: makeable.map((r) => ({ connector: r.connector, repo: r.repo, name: r.name })) }))
      .then((r) => {
        setConfirm(false);
        if (!r) return;
        setOutcomes(Object.fromEntries(r.results.map((x) => [rowKey({ ...x, kind: "label" }), { result: x.result, error: x.result === "failed" ? x.error : undefined }])));
        // Check again by itself; the outcomes stay on their rows until Check again.
        call<RequirementsResult>("pipeline.requirements", args).then(setData, () => {});
      });

  return (
    <Modal title={`${p.name}: setup`} onClose={onClose} wide>
      <div className="stack" data-testid="setup">
        <p style={{ margin: 0 }}>Labels and types this pipeline needs on its code host.</p>
        {dirty && <p className="dim small" style={{ margin: 0 }}>Checking your unsaved changes.</p>}
        {error ? (
          <Err error={error} />
        ) : !data ? (
          <Loading what="Checking…" />
        ) : rows.length === 0 ? (
          <p data-testid="setup-nothing">This pipeline needs nothing set up on a code host.</p>
        ) : (
          <>
            {missing.length === 0 && rows.every((r) => r.status === "present") && (
              <p className="ok-text" data-testid="setup-all-there">
                ✓ Everything this pipeline needs is there.
              </p>
            )}
            <table className="vs-table" data-testid="setup-table">
              <thead>
                <tr>
                  <th>Kind</th>
                  <th>Name</th>
                  <th>Where</th>
                  <th>Used by</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={rowKey(r)} data-testid={`setup-row-${r.name}`}>
                    <td>{kindName(r)}</td>
                    <td>{r.kind === "label" ? <span className="label-chip" style={r.color ? { background: `#${r.color}` } : undefined}>{r.name}</span> : r.name}</td>
                    <td>
                      {nameOf(r.connector)} · {r.repo ?? "Can't tell which repo"}
                    </td>
                    <td>{r.usedBy.join(", ")}</td>
                    <td>
                      <Status r={r} outcome={outcomes[rowKey(r)]} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.some((r) => r.status === "missing") && (
              <section className="stack" data-testid="setup-script">
                <div className="row">
                  <h3 style={{ margin: 0 }}>Script</h3>
                  <span className="grow" />
                  <label className="small">
                    Shell{" "}
                    <select value={shell} onChange={(e) => setShell(e.target.value as typeof shell)} aria-label="Shell">
                      <option value="bash">Bash</option>
                      <option value="powershell">PowerShell</option>
                    </select>
                  </label>
                  <button
                    onClick={() =>
                      void copy(script).then((ok) => {
                        if (!ok) return;
                        setCopied(true);
                        setTimeout(() => setCopied(false), 2000);
                      })
                    }
                    data-testid="setup-copy"
                  >
                    {copied ? "Copied" : "Copy"}
                  </button>
                </div>
                <pre className="setup-script" data-testid="setup-script-text">
                  {script}
                </pre>
                <p className="dim small" style={{ margin: 0 }}>
                  Needs the GitHub CLI (<code>gh</code>), signed in to an account that can write to the repo.
                </p>
              </section>
            )}
          </>
        )}
        <Err error={act.error} />
        <div className="row">
          <span className="grow" />
          <button
            onClick={() => {
              setOutcomes({});
              load();
            }}
            disabled={act.busy}
            data-testid="setup-recheck"
          >
            Check again
          </button>
          {data?.canCreate && makeable.length > 0 && (
            <button className="primary" disabled={act.busy} onClick={() => setConfirm(true)} data-testid="setup-create">
              Create missing labels…
            </button>
          )}
          <button onClick={onClose}>Close</button>
        </div>
      </div>
      {confirm && (
        <Modal title="Create labels?" onClose={() => setConfirm(false)}>
          <p>Night Shift will create these labels with the {[...new Set(makeable.map((r) => nameOf(r.connector)))].join(", ")} connection:</p>
          <ul>
            {makeable.map((r) => (
              <li key={rowKey(r)}>
                <code>{r.name}</code> on {r.repo}
              </li>
            ))}
          </ul>
          <div className="row">
            <span className="grow" />
            <button onClick={() => setConfirm(false)}>Cancel</button>
            <button className="primary" disabled={act.busy} onClick={create} data-testid="setup-confirm-create">
              Create
            </button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
