import { useEffect, useState } from "react";
import { Err, Field, Modal } from "../../components";
import { call, useAction } from "../../lib";
import { lineDiff } from "../../../shared/diff";
import type { SampleInput } from "../../../shared/samples";
import type { Problem } from "./types";
import { trimDiff, upgradedText } from "./sample-update";

/** What pipeline.upgrade's dry run says about one pipeline. */
export interface UpgradePlan {
  id: string;
  name: string;
  sample: string;
  title: string;
  from: number;
  to: number;
  edited: boolean;
  before: string;
  after: string;
  answerErrors: Record<string, string>;
  inputs: SampleInput[];
  answers: Record<string, string>;
  problems: Problem[];
  newConnectors: { id: string; name: string }[];
}

interface Props {
  /** The pipelines to upgrade together: one, or a set. */
  ids: string[];
  /** Pipelines of the set that can't be upgraded in place (named in the dialog). */
  left?: string[];
  onClose(): void;
  /** After the upgrade: the canvas reloads. */
  onDone(message: string): void;
  /** New from latest instead, for the pipeline on the first tab. */
  onNewInstead(id: string): void;
}

/**
 * Upgrade to the sample's latest version: the changes (a diff of the pipeline's YAML), what has to be
 * answered, the problems it would have, then Upgrade. The dry run is run again whenever an answer changes.
 */
export function UpgradeDialog({ ids, left, onClose, onDone, onNewInstead }: Props) {
  const [extra, setExtra] = useState<Record<string, Record<string, string>>>({});
  const [plans, setPlans] = useState<UpgradePlan[] | null>(null);
  const [tab, setTab] = useState(0);
  const act = useAction();
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify([ids, extra]);

  useEffect(() => {
    let live = true;
    setError(null);
    const t = setTimeout(
      () =>
        call<{ pipelines: UpgradePlan[] }>("pipeline.upgrade", { ids, answers: extra, dryRun: true }).then(
          (r) => live && setPlans(r.pipelines),
          (e) => live && setError((e as Error).message),
        ),
      plans ? 300 : 0,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const wrong = plans?.some((p) => Object.keys(p.answerErrors).length > 0) ?? true;
  const set = ids.length > 1;
  const cur = plans?.[Math.min(tab, (plans?.length ?? 1) - 1)];
  const errors = plans?.reduce((n, p) => n + p.problems.filter((x) => x.level === "error").length, 0) ?? 0;
  const title = set ? `Upgrade ${ids.length} pipelines to the latest version of their sample` : cur ? `Upgrade ${cur.name} to version ${cur.to} of its sample` : "Upgrade to the latest version of its sample";

  const apply = () =>
    void act
      .run(() => call<{ pipelines: { id: string; stopped: boolean }[] }>("pipeline.upgrade", { ids, answers: extra }))
      .then((r) => r && onDone(upgradedText(r.pipelines.length, r.pipelines.filter((x) => x.stopped).length)));

  return (
    <Modal title={title} onClose={onClose} wide>
      <div data-testid="upgrade-dialog">
        {!!left?.length && (
          <p className="small dim" data-testid="upgrade-left">
            Can't be upgraded in place: {left.join(", ")}.
          </p>
        )}
        {!plans && !error && <p className="dim">Working out the changes…</p>}
        {error && <Err error={error} />}
        {plans && set && (
          <div className="row" role="tablist">
            {plans.map((p, i) => (
              <button key={p.id} role="tab" aria-selected={i === tab} className={i === tab ? "small primary" : "small"} onClick={() => setTab(i)}>
                {p.name}
                {Object.keys(p.answerErrors).length > 0 ? " •" : ""}
              </button>
            ))}
          </div>
        )}
        {cur && (
          <Plan
            key={cur.id}
            p={cur}
            extra={extra[cur.id] ?? {}}
            setAnswer={(k, v) => setExtra((e) => ({ ...e, [cur.id]: { ...e[cur.id], [k]: v } }))}
          />
        )}
        <Err error={act.error} />
        <div className="row">
          <span className="grow" />
          {plans && !set && plans[0] && (
            <button onClick={() => onNewInstead(plans[0]!.id)} data-testid="upgrade-new-instead">
              New from latest instead
            </button>
          )}
          <button onClick={onClose}>Cancel</button>
          <button
            className="primary"
            disabled={!plans || wrong || act.busy}
            title={wrong ? "Answer the questions first" : errors ? "It will be saved with these problems; a running pipeline is stopped." : ""}
            onClick={apply}
            data-testid="upgrade-apply"
          >
            {set ? `Upgrade all (${ids.length})` : "Upgrade"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function Plan({ p, extra, setAnswer }: { p: UpgradePlan; extra: Record<string, string>; setAnswer(k: string, v: string): void }) {
  const diff = trimDiff(lineDiff(p.before, p.after));
  const changed = diff.some((d) => "op" in d && d.op !== " ");
  const errors = p.problems.filter((x) => x.level === "error");
  return (
    <div className="stack">
      {p.edited && (
        <p className="np-warn" data-testid="upgrade-edited">
          ⚠ You've changed this pipeline since it was made from the sample. Upgrading replaces your changes with the sample's. They stay in Versions…, where you can restore them. To keep both, use New from latest instead.
        </p>
      )}
      <p className="small">
        It keeps its name, project and connections, and it keeps running if it is running (items already in it finish on the version they started with). Afterwards it is marked Not reviewed.
      </p>
      {p.inputs.length > 0 && (
        <section>
          <h3>Questions</h3>
          {p.inputs.map((i) => (
            <Field key={i.id} label={i.label} help={i.help}>
              <input value={extra[i.id] ?? p.answers[i.id] ?? ""} onChange={(e) => setAnswer(i.id, e.target.value)} data-testid={`upgrade-answer-${i.id}`} />
              {p.answerErrors[i.id] && <span className="bad small">{p.answerErrors[i.id]}</span>}
            </Field>
          ))}
        </section>
      )}
      {p.newConnectors.length > 0 && (
        <section>
          <h3>New connections</h3>
          <ul>
            {p.newConnectors.map((c) => (
              <li key={c.id}>
                {c.name} ({c.id})
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h3>Changes</h3>
        {changed ? (
          <pre className="vs-diff" data-testid="upgrade-diff">
            {diff.map((d, i) =>
              "skipped" in d ? (
                <div key={i} className="dim">
                  … {d.skipped} unchanged lines
                </div>
              ) : (
                <div key={i} className={d.op === "+" ? "ok" : d.op === "-" ? "bad" : "dim"}>
                  {d.op} {d.line}
                </div>
              ),
            )}
          </pre>
        ) : (
          <p className="dim" data-testid="upgrade-diff">
            The pipeline itself doesn't change.
          </p>
        )}
      </section>
      {p.problems.length > 0 && (
        <section>
          <h3>Problems after the upgrade</h3>
          <ul>
            {p.problems.map((x, i) => (
              <li key={i} className={x.level === "error" ? "bad" : ""}>
                {x.level}: {x.at ? `${x.at}: ` : ""}
                {x.message}
              </li>
            ))}
          </ul>
          {errors.length > 0 && <p className="small dim">It will be saved with these problems; a running pipeline is stopped.</p>}
        </section>
      )}
    </div>
  );
}
