import { useEffect, useRef, useState } from "react";
import { LinkedText } from "../../LinkedText";
import { cls } from "../../lib";
import { allAnswered, answered, COUNTDOWN_SEC, countDown, pick, setOther, type AskQ, type Picks } from "./askAnswers";
import "./work.css";

/** Whether the owner can see it now: not in a hidden tab or window, and not behind a dialog or the Assistant. */
function inFront(el: HTMLElement | null): boolean {
  if (!el || document.visibilityState !== "visible") return false;
  const r = el.getBoundingClientRect();
  const top = Math.max(r.top, 0);
  const bottom = Math.min(r.bottom, window.innerHeight);
  if (!r.width || bottom <= top) return false;
  const at = document.elementFromPoint(r.left + r.width / 2, (top + bottom) / 2);
  return !!at && el.contains(at);
}

/**
 * An Ask me's questions as option buttons, with Other… for a typed answer. When the step says what
 * to go on by and every question is answered, a countdown runs and then goes on by itself. It's
 * paused while you type or the card is busy, restarts on every change and whenever the card can't
 * be seen (another tab, a dialog over it, the window minimized), and Wait stops it.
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
  const [away, setAway] = useState(false);
  const box = useRef<HTMLDivElement>(null);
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
    if (!ready || stopped || paused) return;
    const t = setInterval(() => {
      const seen = inFront(box.current);
      setAway(!seen);
      setLeft((l) => countDown(l, seen));
    }, 1000);
    return () => clearInterval(t);
  }, [ready, stopped, paused]);
  useEffect(() => {
    if (left > 0 || !ready || stopped || paused || fired.current || !inFront(box.current)) return;
    fired.current = true;
    go.current();
  }, [ready, stopped, paused, left]);

  return (
    <div className="wk-questions" role="group" aria-label="Questions" ref={box}>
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
        <p className="row small" data-testid="ask-countdown">
          <span>
            Going on by <strong>{goOn}</strong> {paused ? "once you stop typing" : away ? "once you're back here" : `in ${left} s`}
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
