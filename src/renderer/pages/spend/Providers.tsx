import { useMemo, useState } from "react";
import type { UsageSummary } from "../../../shared/ui";
import { Err, Loading } from "../../components";
import { csv, download, money, tokens, useCall, useProject } from "../../lib";
import { ProviderChart, ProviderTable, providerCsv } from "./ProviderReport";
import { DAY, RangeBar, Stat, isoDay, rangeOf, type Range, type RangeState } from "./shared";
import "./spend.css";

/**
 * Spend → AI providers: what each AI provider and its models cost and used over a range, compared
 * with the range before it; cost over time by provider; CSV export. `start` opens it on the range
 * another tab was showing.
 */
export function Providers({ start }: { start?: RangeState }) {
  const [range, setRange] = useState<Range>(start?.range ?? "7d");
  const [custom, setCustom] = useState(() => start?.custom ?? { from: isoDay(Date.now() - 13 * DAY), to: isoDay(Date.now()) });
  const [compare, setCompare] = useState(start?.compare ?? true);
  // The range is fixed when it's chosen, so live reloads keep the same window.
  const [now, setNow] = useState(() => start?.now ?? Date.now());
  const { from, to } = useMemo(() => rangeOf(range, custom, now), [range, custom, now]);
  const project = useProject();
  const args = { from, to, by: "provider", providers: true, compare: compare ? "previous" : null, tzOffsetMin: -new Date().getTimezoneOffset(), project: project.id ?? undefined };
  const u = useCall<UsageSummary>("usage.summary", args, ["config.changed", "app.ready"]);
  const report = u.data?.providers;

  const exportCsv = () => {
    if (report) download(`night-shift-ai-providers-${isoDay(from)}-to-${isoDay(to - 1)}.csv`, csv(providerCsv(report)));
  };

  return (
    <div className="stack spend">
      <RangeBar range={range} setRange={setRange} custom={custom} setCustom={setCustom} compare={compare} setCompare={setCompare} refresh={() => setNow(Date.now())} onExport={exportCsv} canExport={!!report} />
      <Err error={u.error} />
      {!u.data || !report ? (
        <Loading />
      ) : (
        <>
          <Totals d={u.data} />
          <ProviderChart report={report} />
          <ProviderTable report={report} />
        </>
      )}
    </div>
  );
}

function Totals({ d }: { d: UsageSummary }) {
  const t = d.totals;
  const c = d.compare?.totals;
  return (
    <div className="stat-row" data-testid="provider-totals">
      <Stat label="Cost" value={money(t.cost)} cur={t.cost} prev={c?.cost} lowerIsBetter note={t.apiEquivalent > 0 ? `${money(t.apiEquivalent)} API-equivalent` : undefined} />
      <Stat label="Tokens" value={tokens(t.tokens)} cur={t.tokens} prev={c?.tokens} />
      <Stat label="AI calls" value={String(t.runs)} cur={t.runs} prev={c?.runs} note={t.unknownCost ? `${t.unknownCost} with cost unknown` : undefined} />
    </div>
  );
}
