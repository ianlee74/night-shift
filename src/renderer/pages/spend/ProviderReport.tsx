import type { UsageFigures, UsageSummary } from "../../../shared/ui";
import { Empty } from "../../components";
import { cls, money, tokens } from "../../lib";
import { CellTrend, Chart } from "./shared";
import "./spend.css";

/**
 * The AI provider report's parts: the cost chart (on Summary and AI providers), the table of
 * providers with their models, and the CSV's rows. They only draw what they are given.
 */

export type ProviderReport = NonNullable<UsageSummary["providers"]>;

/** Cost by AI provider over time, and what the chart leaves unsaid: API-equivalent and unknown costs. */
export function ProviderChart({ report, onSee }: { report: ProviderReport; onSee?(): void }) {
  const labels = new Map(report.rows.map((r) => [r.key, r.label]));
  // Past six providers "other" is the folded rest, not a provider with that id.
  const labelOf = (k: string) => (k === "other" && report.rows.length > 6 ? k : (labels.get(k) ?? k));
  const apiEquivalent = report.rows.reduce((x, r) => x + r.apiEquivalent, 0);
  const unknown = report.rows.reduce((x, r) => x + r.unknownCost, 0);
  const notes = [
    apiEquivalent > 0 && `${money(apiEquivalent)} of this is API-equivalent, not billed.`,
    unknown > 0 && (unknown === 1 ? "1 call with cost unknown isn't in this chart." : `${unknown} calls with cost unknown aren't in this chart.`),
  ].filter(Boolean);
  return (
    <section className="card" data-testid="provider-chart">
      <div className="row">
        <h2 style={{ margin: 0 }}>Cost by AI provider</h2>
      </div>
      <Chart s={report.series} format={(v, digits) => money(v, digits)} aria="Cost by AI provider" empty="No cost recorded in this range." labelOf={labelOf} />
      {notes.length > 0 && <p className="dim small">{notes.join(" ")}</p>}
      {onSee && (
        <p className="small">
          <button className="link" onClick={onSee} data-testid="spend-see-providers">
            See providers and models
          </button>
        </p>
      )}
    </section>
  );
}

/** Every provider in the range, each with the models used through it. */
export function ProviderTable({ report }: { report: ProviderReport }) {
  return (
    <section className="card">
      <h2 style={{ margin: 0 }}>Providers and models</h2>
      {!report.rows.length ? (
        <Empty>No AI calls in this range.</Empty>
      ) : (
        <table className="list spend-table" data-testid="provider-table">
          <thead>
            <tr>
              <th>AI provider and model</th>
              <th className="num">Cost</th>
              <th className="num">API-equivalent</th>
              <th className="num">Tokens</th>
              <th className="num">AI calls</th>
              <th className="num">Average</th>
              <th className="num">Cost unknown</th>
            </tr>
          </thead>
          <tbody>
            {report.rows.flatMap((p) => [
              <Row key={p.key} name={p.label} f={p} id={p.key} provider />,
              ...p.models.map((m) => <Row key={`${p.key}/${m.model ?? ""}`} name={m.model} f={m} id={`${p.key}/${m.model ?? ""}`} />),
            ])}
          </tbody>
        </table>
      )}
      <p className="dim small">
        Calls that went to a backup provider count under the provider that answered. API-equivalent is what a subscription's usage would cost at API prices; it isn't billed. Cost unknown counts calls that failed before reporting usage, or whose model has no price (Settings → AI → Accounts &amp; models).
      </p>
    </section>
  );
}

function Row({ name, f, id, provider }: { name: string | null; f: UsageFigures; id: string; provider?: boolean }) {
  // With no known cost at all, a zero would read as free.
  const known = f.unknownCost < f.runs;
  const compared = f.prev !== undefined;
  return (
    <tr className={provider ? "spend-provider" : "spend-model"}>
      <td className={cls("key", name === null && "dim")}>{name ?? "(no model recorded)"}</td>
      <td className="num">
        {known ? money(f.cost) : "—"}
        {known && <CellTrend cur={f.cost} prev={f.prev?.cost} compared={compared} lowerIsBetter fmt={money} testId={`provider-cost-trend-${id}`} />}
      </td>
      <td className="num dim">{f.apiEquivalent ? money(f.apiEquivalent) : ""}</td>
      <td className="num">{tokens(f.tokens)}</td>
      <td className="num">
        {f.runs}
        <CellTrend cur={f.runs} prev={f.prev?.runs} compared={compared} fmt={String} testId={`provider-runs-trend-${id}`} />
      </td>
      <td className="num">
        {known ? money(f.avgCost) : "—"}
        {known && <CellTrend cur={f.avgCost} prev={f.prev?.avgCost} compared={compared} lowerIsBetter fmt={money} testId={`provider-avg-trend-${id}`} />}
      </td>
      <td className="num">{f.unknownCost ? <span className="warn">{f.unknownCost}</span> : ""}</td>
    </tr>
  );
}

/** The CSV's rows: one per provider and model (no subtotals, so a column can be summed), then cost over time per provider. */
export function providerCsv(report: ProviderReport): (string | number | null)[][] {
  const rows: (string | number | null)[][] = [["provider_id", "provider", "model", "cost_usd", "api_equivalent_usd", "calls_with_unknown_cost", "tokens", "runs", "avg_cost_usd"]];
  for (const p of report.rows) for (const m of p.models) rows.push([p.key, p.label, m.model, m.cost.toFixed(6), m.apiEquivalent.toFixed(6), m.unknownCost, m.tokens, m.runs, m.avgCost.toFixed(6)]);
  const { keys, points } = report.series;
  rows.push([]);
  rows.push(["bucket_start", ...keys]);
  for (const p of points) rows.push([new Date(p.start).toISOString(), ...keys.map((k) => (p.values[k] ?? 0).toFixed(6))]);
  return rows;
}
