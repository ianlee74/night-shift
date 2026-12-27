import { useEffect, useMemo, useState } from "react";
import { Err, Field, Modal } from "../../components";
import { call, useAction } from "../../lib";
import { lineDiff } from "../../../shared/diff";
import type { SampleInput } from "../../../shared/samples";
import type { UpgradeChoice, UpgradeCustomization, UpgradePick } from "../../../shared/upgrade";
import type { Problem } from "./types";
import { arranged, Preview } from "./preview";
import { diffPipelines, pipelineOf, type Mark } from "./upgrade-diff";
import { trimDiff, upgradedText } from "./sample-update";
import { CustomizationText, UpgradeReview } from "./UpgradeReview";

/** What pipeline.upgrade's dry run says about one pipeline. */
export interface UpgradePlan {
  id: string;
  name: string;
  sample: string;
  title: string;
  from: number;
  to: number;
  edited: boolean;
  /** False: it isn't known what the owner changed, so every difference is a choice. */
  baseKnown: boolean;
  /** What the owner changed since: each to keep, or give up for the sample's. */
  choices: UpgradeChoice[];
  /** What can't be kept, in words. */
  notes: string[];
  /** The owner's customization notes; they stay while their steps do. */
  customizations: UpgradeCustomization[];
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
 * Upgrade to the sample's latest version: the changes (drawn before and after, listed in words, and the
 * YAML difference one click away), the owner's own changes to keep or give up one at a time, what has to be
 * answered, the problems it would have, then Upgrade. The dry run is run again whenever an answer or a pick changes.
 */
export function UpgradeDialog({ ids, left, onClose, onDone, onNewInstead }: Props) {
  const [extra, setExtra] = useState<Record<string, Record<string, string>>>({});
  const [picks, setPicks] = useState<Record<string, Record<string, UpgradePick>>>({});
  const [plans, setPlans] = useState<UpgradePlan[] | null>(null);
  const [tab, setTab] = useState(0);
  const act = useAction();
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify([ids, extra, picks]);

  useEffect(() => {
    let live = true;
    setError(null);
    const t = setTimeout(
      () =>
        call<{ pipelines: UpgradePlan[] }>("pipeline.upgrade", { ids, answers: extra, choices: picks, dryRun: true }).then(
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
  const undecided = (p: UpgradePlan) => p.choices.filter((c) => !picks[p.id]?.[c.id]).length;
  const open = plans?.reduce((n, p) => n + undecided(p), 0) ?? 0;
  const set = ids.length > 1;
  const cur = plans?.[Math.min(tab, (plans?.length ?? 1) - 1)];
  const errors = plans?.reduce((n, p) => n + p.problems.filter((x) => x.level === "error").length, 0) ?? 0;
  const title = set ? `Upgrade ${ids.length} pipelines to the latest version of their sample` : cur ? `Upgrade ${cur.name} to version ${cur.to} of its sample` : "Upgrade to the latest version of its sample";

  const apply = () =>
    void act
      .run(() => call<{ pipelines: { id: string; stopped: boolean; paused?: boolean }[] }>("pipeline.upgrade", { ids, answers: extra, choices: picks }))
      .then((r) => r && onDone(upgradedText(r.pipelines.length, r.pipelines.filter((x) => x.stopped).length, r.pipelines.filter((x) => x.paused).length)));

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
                {Object.keys(p.answerErrors).length > 0 || undecided(p) > 0 ? " •" : ""}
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
            picks={picks[cur.id] ?? {}}
            onPick={(add) => setPicks((x) => ({ ...x, [cur.id]: { ...x[cur.id], ...add } }))}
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
            disabled={!plans || wrong || open > 0 || act.busy}
            title={wrong ? "Answer the questions first" : open ? `Decide on your changes first (${open} left)` : errors ? "It will be saved with these problems; a running pipeline is stopped." : ""}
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

function Plan({ p, extra, setAnswer, picks, onPick }: { p: UpgradePlan; extra: Record<string, string>; setAnswer(k: string, v: string): void; picks: Record<string, UpgradePick>; onPick(add: Record<string, UpgradePick>): void }) {
  const errors = p.problems.filter((x) => x.level === "error");
  // A note on a step with a change to decide shows with that change; the rest are listed here (one whose step goes is in `notes`).
  const otherNotes = p.customizations.filter((x) => !x.gone && !p.choices.some((c) => c.boxes.includes(x.id)));
  return (
    <div className="stack">
      <p className="small">
        It keeps its name, project and connections. Afterwards it is marked Not reviewed. If it is running, it is paused until you press Mark reviewed, which resumes it: it takes in nothing new meanwhile, and items already in it finish on the version they started with. If you had paused it yourself, it stays paused.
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
      {p.choices.length > 0 && <UpgradeReview choices={p.choices} customizations={p.customizations} baseKnown={p.baseKnown} picks={picks} onPick={onPick} />}
      {otherNotes.length > 0 && (
        <section className="stack" data-testid="upgrade-customizations">
          <h3>Customization notes</h3>
          <p className="small dim">You wrote these on steps with nothing to decide above. Check that they still hold in the new version. The notes stay on their steps.</p>
          {otherNotes.map((x) => (
            <CustomizationText key={x.id} c={x} />
          ))}
        </section>
      )}
      {p.notes.length > 0 && (
        <ul className="np-warn" data-testid="upgrade-notes">
          {p.notes.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      )}
      <Changes p={p} />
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

/** The box to open the drawing at: the first one added (or removed, drawing Now), else the first changed. */
const focusOf = (boxes: Record<string, Mark>, first: Mark) => Object.keys(boxes).find((id) => boxes[id] === first) ?? Object.keys(boxes)[0];

const MARK_WORDS: Record<Mark, string> = { added: "New", changed: "Changed", removed: "Removed" };
const MARK_CLASS: Record<Mark, string> = { added: "ok-text", changed: "warn-text", removed: "bad" };

/**
 * The changes: the pipeline drawn after the upgrade (new boxes and lines green, changed ones amber) or as
 * it is now (what goes red), the changes in words, and the YAML difference behind a disclosure.
 */
function Changes({ p }: { p: UpgradePlan }) {
  const [side, setSide] = useState<"after" | "before">("after");
  const diff = useMemo(() => trimDiff(lineDiff(p.before, p.after)), [p.before, p.after]);
  const yamlChanged = diff.some((d) => "op" in d && d.op !== " ");
  const model = useMemo(() => {
    const before = pipelineOf(p.before);
    const after = pipelineOf(p.after);
    if (!before || !after) return null;
    return { before: arranged(before), after: arranged(after), diff: diffPipelines(before, after) };
  }, [p.before, p.after]);
  const removed = model?.diff.changes.some((c) => c.mark === "removed");
  return (
    <section>
      <h3>Changes</h3>
      {!yamlChanged ? (
        <p className="dim" data-testid="upgrade-no-change">
          The pipeline itself doesn't change.
        </p>
      ) : (
        model && (
          <div className="stack" data-testid="upgrade-drawing">
            {model.diff.changes.length > 0 ? (
              <ul className="up-changes small" data-testid="upgrade-changes">
                {model.diff.changes.map((c, i) => (
                  <li key={i}>
                    <span className={`tag ${MARK_CLASS[c.mark]}`}>{MARK_WORDS[c.mark]}</span>
                    {c.text}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="small dim" data-testid="upgrade-changes">
                Only where boxes are drawn, or their descriptions, change.
              </p>
            )}
            <Preview
              key={side}
              pipeline={side === "after" ? model.after : model.before}
              marks={side === "after" ? model.diff.after : model.diff.before}
              title={null}
              minScale={0.6}
              focus={focusOf(side === "after" ? model.diff.after.boxes : model.diff.before.boxes, side === "after" ? "added" : "removed")}
              tools={
                <div className="pc-seg" role="group" aria-label="Which version to draw">
                  <button className={side === "after" ? "on" : ""} onClick={() => setSide("after")} data-testid="upgrade-side-after">
                    After the upgrade
                  </button>
                  <button className={side === "before" ? "on" : ""} onClick={() => setSide("before")} data-testid="upgrade-side-before">
                    Now
                  </button>
                </div>
              }
            />
            <div className="up-legend small dim">
              {side === "after" ? (
                <>
                  <span>
                    <span className="sw" style={{ background: "var(--ok)" }} />
                    New
                  </span>
                  <span>
                    <span className="sw" style={{ background: "var(--warn-text)" }} />
                    Changed
                  </span>
                  {removed && <span>Removed steps and lines show under Now.</span>}
                </>
              ) : (
                <>
                  <span>
                    <span className="sw" style={{ background: "var(--bad)" }} />
                    Removed
                  </span>
                  <span>
                    <span className="sw" style={{ background: "var(--warn-text)" }} />
                    Changed
                  </span>
                </>
              )}
            </div>
          </div>
        )
      )}
      {yamlChanged && (
        <details open={!model}>
          <summary className="small">The YAML differences</summary>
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
        </details>
      )}
    </section>
  );
}
