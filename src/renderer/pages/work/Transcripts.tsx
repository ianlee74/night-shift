import { useEffect, useRef, useState } from "react";
import { Err, Toggle } from "../../components";
import { call, money, ms, tokens, when } from "../../lib";
import { addLive, notSaved, type LiveStep } from "./live-steps";
import { callTokens, type AiCall, type Step } from "./types";
import { itemCost } from "./totals";

/** The inspector's AI calls tab, and the live steps the Timeline shows too. */

interface Session {
  session: string;
  steps?: Step[];
  lines?: unknown[];
}

/**
 * The item's AI runs from their transcripts, plus live events while one runs. A transcript can be
 * long, so it's read only while a tab that shows it is open (`wanted`), and again when a run has
 * ended: `ended` is how many AI calls are recorded, and a call is recorded when it ends. `since` is
 * the live steps the transcripts, as they were read, don't have.
 */
export function useRun(id: number, full: boolean, wanted: boolean, ended: number) {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [live, setLive] = useState<LiveStep[]>([]);
  const [since, setSince] = useState<LiveStep[]>([]);
  /** Every live step so far, for a transcript to be compared with when it's in. */
  const all = useRef<LiveStep[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setLive([]), [id, ended]);
  useEffect(() => {
    all.current = [];
    setSince([]);
    return window.nightShift.on("run.event", (ev) => {
      const e = ev as { workId: number; sessionId?: string } & Step;
      if (e.workId !== id) return;
      const s: LiveStep = { type: e.type, text: e.text, session: e.sessionId };
      all.current = addLive(all.current, s);
      setLive((l) => addLive(l, s));
      setSince((l) => addLive(l, s));
    });
  }, [id]);
  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    call<Session[]>("work.transcript", { id, full })
      .then((r) => alive && (setSessions(r), setError(null), full || setSince(notSaved(all.current, r))))
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [id, full, wanted, ended]);
  return { sessions, live, since, error };
}

/** One AI call: when, who and what for, the real provider and model, tokens, time and recorded cost. */
export function CallRow({ c, worker }: { c: AiCall; worker: string | null }) {
  const parts = [
    `${(c.input_tokens ?? 0).toLocaleString()} in`,
    `${(c.output_tokens ?? 0).toLocaleString()} out`,
    c.cache_read ? `${tokens(c.cache_read)} cache read` : "",
    c.cache_write ? `${tokens(c.cache_write)} cache write` : "",
    ms(c.duration_ms),
    c.cost_source === "api-equivalent" ? "API-equivalent" : (c.cost_source ?? ""),
  ].filter(Boolean);
  return (
    <li>
      <div className="row mono">
        <span className="dim" title={new Date(c.at).toLocaleString()}>
          {when(c.at)}
        </span>
        <span>{[worker, c.task].filter(Boolean).join(" · ")}</span>
        <span className="grow" />
        <span title={`${callTokens(c).toLocaleString()} tokens, cache included`}>{money(c.cost_usd)}</span>
      </div>
      <div className="wk-soft mono">
        {c.provider}
        {c.model ? ` / ${c.model}` : ""}
      </div>
      <div className="dim mono">{parts.join(" · ")}</div>
      {c.reason && <div className="dim small">{c.reason}</div>}
      {!c.ok && <div className="bad small">{c.error ?? "Failed"}</div>}
    </li>
  );
}

/** What it has cost to run this item so far: every AI call, cache tokens included. */
export function ItemCost({ ai }: { ai: AiCall[] }) {
  const { cost, apiEq, unknown } = itemCost(ai);
  return (
    <p className="small">
      Total to run this item: <b>{money(cost)}</b> · {tokens(ai.reduce((x, c) => x + callTokens(c), 0))} tokens (cache included) · {ai.length} call{ai.length === 1 ? "" : "s"}
      {apiEq > 0 && <span className="dim"> · {money(apiEq)} of it API-equivalent (subscription, not billed)</span>}
      {unknown > 0 && <span className="dim"> · {unknown} with cost unknown</span>}
    </p>
  );
}

/** The transcript viewer: each AI session's steps (or its raw lines), and what is streaming now. */
export function Transcripts({ running, run, full, setFull }: { running: boolean; run: ReturnType<typeof useRun>; full: boolean; setFull(v: boolean): void }) {
  const has = (run.sessions?.length ?? 0) > 0 || run.since.length > 0;
  if (!has && !running) return <Err error={run.error} />;
  return (
    <div className="wk-block">
      <div className="row">
        <span className="wk-cap">{running ? "Live run" : "AI runs"}</span>
        {running && <span className="badge accent">running</span>}
        <span className="grow" />
        <Toggle on={full} onChange={setFull} label="Full transcript" />
      </div>
      <Err error={run.error} />
      {(run.sessions ?? []).map((s) => (
        <div key={s.session}>
          <div className="small">
            Session <span className="mono">{s.session}</span>
          </div>
          {full ? <pre className="wk-code wk-raw">{(s.lines ?? []).map((l) => JSON.stringify(l)).join("\n")}</pre> : <Steps steps={s.steps ?? []} />}
        </div>
      ))}
      {!full && run.since.length > 0 && (
        <>
          <div className="wk-cap">Now</div>
          <Steps steps={run.since} />
        </>
      )}
    </div>
  );
}

export function Steps({ steps }: { steps: Step[] }) {
  if (!steps.length) return <p className="dim small">No steps yet.</p>;
  return (
    <ul className="wk-steps">
      {steps.map((s, i) => (
        <li key={i} className={s.type === "tool" ? "tool" : s.type === "result" ? "result" : s.type === "tool_result" ? "bad" : ""}>
          {s.type === "tool" ? "▸ " : ""}
          {s.text}
        </li>
      ))}
    </ul>
  );
}
