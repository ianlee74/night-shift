import { useContext } from "react";
import { call, cls, NavContext, useCall } from "./lib";
import { ProviderIcon } from "./pages/settings/ProviderIcon";
import { clock, CREDIT_HELP, LIMITS_HELP, limitsLine, mainWindows, relative, usd, usedScore, windowName, windowText, windowTone, worstTone, type LimitsEntry, type LimitWin } from "../shared/limits";

/** A labelled bar for one limit window. A window without a percent shows its state only. */
export function LimitBar({ w, label, big }: { w: LimitWin; label?: string; big?: boolean }) {
  const tone = windowTone(w);
  const pct = tone === "black" ? 100 : w.usedPct;
  const text =
    w.kind === "credit"
      ? tone === "black"
        ? "used up"
        : usd(w.remainingUsd ?? 0)
      : w.state === "limited"
        ? "limited"
        : w.usedPct !== undefined
          ? `${w.usedPct}%`
          : w.state === "warning"
            ? "near"
            : "OK";
  return (
    <div className={cls("limit-bar", big && "big")} title={windowText(w)} data-tone={tone}>
      <span className="limit-label small">{label ?? windowName(w)}</span>
      <span className="limit-track" aria-hidden="true">
        <span className={cls("limit-fill", tone)} style={{ width: `${pct ?? (w.state === "warning" ? 80 : 4)}%` }} />
      </span>
      <span className="limit-pct small mono">{text}</span>
    </div>
  );
}

export function useLimits() {
  return useCall<Record<string, LimitsEntry>>("provider.limits", {}, ["provider.limits", "config.changed", "app.ready"], 60_000);
}

function tip(e: LimitsEntry): string {
  return `${limitsLine(e.name, e)}\n${e.kind === "prepaid" ? CREDIT_HELP : LIMITS_HELP}`;
}

/** The always-visible block at the bottom of the left panel (Option A). Hidden with no subscription accounts. */
export function LimitsMeter() {
  const nav = useContext(NavContext);
  const lim = useLimits();
  const rows = Object.entries(lim.data ?? {})
    .filter(([, e]) => e.kind === "subscription" || e.kind === "prepaid")
    .sort((a, b) => usedScore(b[1]) - usedScore(a[1]));
  if (!rows.length) return null;
  const shown = rows.slice(0, 3);
  const open = (id?: string) => nav.go("settings", { tab: "ai", view: "accounts", ...(id ? { id } : {}) });
  return (
    <div className="limits-meter" data-testid="limits-meter" aria-label="AI limits">
      <div className="small dim limits-head" title={LIMITS_HELP}>
        AI limits
      </div>
      {shown.map(([id, e]) => {
        const { five, week } = mainWindows(e);
        const limited = e.pausedUntil || e.windows.some((w) => w.kind !== "credit" && w.state === "limited");
        const until = e.pausedUntil ?? e.windows.find((w) => w.kind !== "credit" && w.state === "limited")?.resetsAt;
        const worst = !e.windows.length ? "none" : worstTone(e.windows);
        const credit = e.windows.find((w) => w.kind === "credit");
        return (
          <button key={id} className="limits-row" title={tip(e)} onClick={() => open(id)} data-testid={`limits-${id}`}>
            <span className="limits-name small">
              <ProviderIcon type={e.type} size={14} />
              <span>{e.name}</span>
              <span className={cls("limit-dot", worst)} aria-hidden="true" />
            </span>
            {limited ? (
              <span className="bad small">Paused{until ? ` · ${clock(until)}` : ""}</span>
            ) : e.kind === "prepaid" ? (
              credit ? <LimitBar w={credit} label="$" /> : <span className="dim small">No reading yet</span>
            ) : e.windows.length ? (
              <>
                {five && <LimitBar w={five} label="5h" />}
                {week && <LimitBar w={week} label="wk" />}
                {!five && !week && e.windows[0] && <LimitBar w={e.windows[0]} />}
              </>
            ) : (
              <span className="dim small">No reading yet</span>
            )}
          </button>
        );
      })}
      {rows.length > shown.length && (
        <button className="link small" onClick={() => open()}>
          +{rows.length - shown.length} more
        </button>
      )}
    </div>
  );
}

/** The Usage limits block of one account in Accounts & models. */
export function UsageLimits({ id }: { id: string }) {
  const lim = useLimits();
  const e = lim.data?.[id];
  if (!e) return null;
  const paused = e.pausedUntil;
  return (
    <section className="card" data-testid={`usage-limits-${id}`}>
      <div className="row">
        <h2 style={{ margin: 0 }}>Usage limits</h2>
        <span className="grow" />
        {paused && (
          <button onClick={() => void call("provider.clear-pause", { name: id }).then(() => lim.reload())} title="Lets work use this account again before the limit resets.">
            Lift the pause
          </button>
        )}
      </div>
      {e.kind === "api" ? (
        <p className="dim small">No 5-hour or weekly limits (pay as you go).</p>
      ) : e.kind === "prepaid" ? (
        <>
          {!e.windows.length && <p className="dim small">No credit reading yet: shown after the next status check.</p>}
          {e.windows.map((w, i) => (
            <div key={i} className="limit-detail">
              <LimitBar w={w} label="Credit left" big />
              <span className="dim small">
                {w.state === "limited" ? "Used up" : windowTone(w) === "green" ? "OK" : "Low"}
                {w.remainingUsd !== undefined ? ` · ${usd(Math.max(0, w.remainingUsd))} left${w.topOffUsd ? ` of ${usd(w.topOffUsd)} top-off` : ""}` : ""}
              </span>
            </div>
          ))}
          <p className="dim small">
            {e.at ? `As of ${clock(e.at)}. ` : ""}
            {CREDIT_HELP}
          </p>
        </>
      ) : (
        <>
          {!e.windows.length && <p className="dim small">No reading yet: shown after the next agent run.</p>}
          {e.windows.map((w, i) => (
            <div key={i} className="limit-detail">
              <LimitBar w={w} big />
              <span className="dim small">
                {w.state === "limited" ? "Limited" : w.state === "warning" ? "Near the limit" : "OK"}
                {w.resetsAt ? ` · resets ${clock(w.resetsAt)} (${relative(w.resetsAt)})` : ""}
              </span>
            </div>
          ))}
          {paused && <p className="bad small">Paused until {new Date(paused).toLocaleString()}.</p>}
          <p className="dim small">
            {e.at ? `As of ${clock(e.at)}. ` : ""}
            {LIMITS_HELP}
          </p>
        </>
      )}
    </section>
  );
}
