import { useEffect, useRef, useState } from "react";
import { LinkedText } from "../../LinkedText";
import { cls } from "../../lib";
import { allAnswered, answered, pick, setOther, type AskQ, type Picks } from "./askAnswers";
import "./work.css";

export const COUNTDOWN_SEC = 5;

/**
 * An Ask me's questions as option buttons, with Other… for a typed answer. When the step says what
 * to go on by and every question is answered, a countdown runs and then goes on by itself. It's
 * paused while you type or the card is busy, restarts on every change, and Wait stops it.
 */
export function AskQuestions({
  id,
  needs,
  questions,
  picks,
  onChange,
  goOn,
  paused,
  onGoOn,
}: {
  id: number;
  needs: number;
  questions: AskQ[];
  picks: Picks;
  onChange(p: Picks): void;
  goOn?: string | null;
  paused: boolean;
  onGoOn(): void;
}) {
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [left, setLeft] = useState(COUNTDOWN_SEC);
  const [stopped, setStopped] = useState(false);
  const fired = useRef(false);
  const go = useRef(onGoOn);
  go.current = onGoOn;
  const ready = !!goOn && allAnswered(questions, picks);

  // Every change (or a new question) starts the countdown over.
  useEffect(() => {
    setLeft(COUNTDOWN_SEC);
    setStopped(false);
    fired.current = false;
  }, [picks, needs]);

  useEffect(() => {
    if (!ready || stopped || paused || fired.current) return;
    if (left <= 0) {
      fired.current = true;
      go.current();
      return;
    }
    const t = setTimeout(() => setLeft((l) => l - 1), 1000);
    return () => clearTimeout(t);
  }, [ready, stopped, paused, left]);

  return (
    <div className="wk-questions" aria-label="Questions">
      {questions.map((q, i) => (
        <div key={i} className="wk-q">
          <p className="wk-question">
            <strong>{i + 1}.</strong> <LinkedText text={q.question} workId={id} />
          </p>
          <div className="row" role="group" aria-label={`Options for question ${i + 1}`}>
            {q.options.map((o, j) => (
              <button
                key={o}
                type="button"
                className={cls("wk-opt", picks.sel[i]?.includes(o) && "on")}
                aria-pressed={!!picks.sel[i]?.includes(o)}
                data-testid={`ask-q-${i}-opt-${j}`}
                onClick={() => onChange(pick(picks, i, o, q.multiple))}
              >
                {o}
              </button>
            ))}
            <button
              type="button"
              className={cls("wk-opt", (open.has(i) || !!picks.other[i]) && "on")}
              aria-pressed={open.has(i) || !!picks.other[i]}
              data-testid={`ask-q-${i}-other`}
              onClick={() =>
                setOpen((s) => {
                  const n = new Set(s);
                  if (n.has(i)) n.delete(i);
                  else n.add(i);
                  return n;
                })
              }
            >
              Other…
            </button>
            {q.multiple && <span className="dim small">pick any</span>}
            {answered(picks, i) && <span className="ok-text small">✓</span>}
          </div>
          {(open.has(i) || !!picks.other[i]) && (
            <input
              className="grow"
              autoFocus={open.has(i) && !picks.other[i]}
              aria-label={`Other answer for question ${i + 1}`}
              placeholder="Your own answer"
              value={picks.other[i] ?? ""}
              onChange={(e) => onChange(setOther(picks, i, e.target.value, q.multiple))}
              data-testid={`ask-q-${i}-other-input`}
            />
          )}
        </div>
      ))}
      {ready && !stopped && (
        <p className="row small" role="status" data-testid="ask-countdown">
          <span>
            Going on by <strong>{goOn}</strong> {paused ? "once you stop typing" : `in ${Math.max(0, left)} s`}
          </span>
          <button type="button" onClick={() => setStopped(true)}>
            Wait
          </button>
        </p>
      )}
      {ready && stopped && <p className="dim small">Waiting for you. Press {goOn}, or change an answer to start the countdown again.</p>}
    </div>
  );
}
