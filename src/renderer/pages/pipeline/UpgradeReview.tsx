import { useState } from "react";
import { lineDiff } from "../../../shared/diff";
import type { UpgradeChoice, UpgradeCustomization, UpgradePick } from "../../../shared/upgrade";
import { nextOpen, trimDiff } from "./sample-update";

interface Props {
  choices: UpgradeChoice[];
  /** The owner's customization notes, shown with the changes to their steps. */
  customizations: UpgradeCustomization[];
  /** False: every difference is listed, since it isn't known which the owner made. */
  baseKnown: boolean;
  picks: Record<string, UpgradePick>;
  onPick(add: Record<string, UpgradePick>): void;
}

/** Steps through what the owner changed since the sample: keep each, or take the sample's. */
export function UpgradeReview({ choices, customizations, baseKnown, picks, onPick }: Props) {
  const [index, setIndex] = useState(0);
  const at = Math.min(index, choices.length - 1);
  const c = choices[at]!;
  const left = choices.filter((x) => !picks[x.id]);
  const pick = (p: UpgradePick) => {
    onPick({ [c.id]: p });
    setIndex(nextOpen(choices, { ...picks, [c.id]: p }, at));
  };
  const rest = (p: UpgradePick) => onPick(Object.fromEntries(left.map((x) => [x.id, p])));
  const mine = baseKnown ? "Keep mine" : "Keep the pipeline's";
  return (
    <section className="up-review stack" data-testid="upgrade-review">
      <div className="row">
        <h3 className="grow">{baseKnown ? "Your changes" : "Differences"}</h3>
        <span className="small dim" data-testid="upgrade-review-count">
          {choices.length - left.length} of {choices.length} decided
        </span>
      </div>
      <p className="small dim">
        {baseKnown
          ? "You changed these since the pipeline was made from the sample. Keep yours or take the sample's for each. Everything else is updated to the new version."
          : "Night Shift doesn't know how this pipeline looked when it was made from the sample (it was copied or imported), so every difference is listed. Keep the pipeline's or take the sample's for each."}
      </p>
      <div className="stack" data-testid="upgrade-choice">
        <h4>
          {at + 1}. {c.title}
        </h4>
        {baseKnown && c.sampleChanged && <p className="small warn-text">The new version changes this too.</p>}
        {customizations
          .filter((x) => c.boxes.includes(x.id))
          .map((x) => (
            <CustomizationText key={x.id} c={x} />
          ))}
        <Values c={c} baseKnown={baseKnown} />
        <div className="row">
          <button className={picks[c.id] === "mine" ? "small primary" : "small"} aria-pressed={picks[c.id] === "mine"} onClick={() => pick("mine")} data-testid="upgrade-keep">
            {mine}
          </button>
          <button className={picks[c.id] === "sample" ? "small primary" : "small"} aria-pressed={picks[c.id] === "sample"} onClick={() => pick("sample")} data-testid="upgrade-take">
            Use the sample's
          </button>
          <span className="grow" />
          <button className="small" disabled={at === 0} onClick={() => setIndex(at - 1)}>
            Back
          </button>
          <button className="small" disabled={at === choices.length - 1} onClick={() => setIndex(at + 1)}>
            Next
          </button>
        </div>
      </div>
      {choices.length > 1 && (
        <>
          <ul className="up-list small">
            {choices.map((x, i) => (
              <li key={x.id}>
                <button className="small" aria-current={i === at} onClick={() => setIndex(i)}>
                  <span className="grow">{x.title}</span>
                  <span className={picks[x.id] ? "ok-text" : "dim"}>{picks[x.id] === "mine" ? "Kept" : picks[x.id] === "sample" ? "Sample's" : "Not decided"}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="row">
            <button className="small" disabled={!left.length} onClick={() => rest("mine")} data-testid="upgrade-keep-rest">
              {mine} for the rest
            </button>
            <button className="small" disabled={!left.length} onClick={() => rest("sample")} data-testid="upgrade-take-rest">
              Use the sample's for the rest
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** One of the owner's customization notes, said with the step it is on. */
export function CustomizationText({ c }: { c: UpgradeCustomization }) {
  return (
    <p className="up-note small" data-testid={`upgrade-customization-${c.id}`}>
      <strong>Customization note on {c.name}:</strong> {c.note}
    </p>
  );
}

const LONG = 200;

/** A long text as a line difference from the owner's to the sample's; anything short side by side. */
function Values({ c, baseKnown }: { c: UpgradeChoice; baseKnown: boolean }) {
  const { was, mine, sample } = c;
  const mineName = baseKnown ? "Yours" : "The pipeline's";
  if (mine !== null && sample !== null && Math.max(mine.length, sample.length) > LONG)
    return (
      <div className="stack">
        <Diff title={`From ${baseKnown ? "yours" : "the pipeline's"} (−) to the new version's (+)`} a={mine} b={sample} testid="upgrade-choice-diff" />
        {baseKnown && c.sampleChanged && was !== null && (
          <details>
            <summary className="small">What you changed</summary>
            <Diff title="From the original sample (−) to yours (+)" a={was} b={mine} />
          </details>
        )}
      </div>
    );
  const cols: [string, string | null][] = [...(baseKnown ? ([["Original sample", was]] as [string, string | null][]) : []), [mineName, mine], ["New version", sample]];
  return (
    <div className="up-values small">
      {cols.map(([name, v]) => (
        <div key={name}>
          <span className="dim">{name}</span>
          <pre>{v === null ? (/^(box|line):/.test(c.id) ? "None" : "Not set") : v || "(empty)"}</pre>
        </div>
      ))}
    </div>
  );
}

function Diff({ title, a, b, testid }: { title: string; a: string; b: string; testid?: string }) {
  return (
    <div>
      <span className="small dim">{title}</span>
      <pre className="vs-diff" data-testid={testid}>
        {trimDiff(lineDiff(a, b)).map((d, i) =>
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
    </div>
  );
}
