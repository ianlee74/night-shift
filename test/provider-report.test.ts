import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ProviderUsage, UsageFigures, UsageSummary } from "../src/shared/ui.js";

type ProviderReport = NonNullable<UsageSummary["providers"]>;
// Loaded by a path tsc doesn't follow: the tests are checked without the browser's types, which this file needs.
const FILE: string = "../src/renderer/pages/spend/ProviderReport.tsx";
const { ProviderChart, ProviderTable, providerCsv } = (await import(/* @vite-ignore */ FILE)) as {
  ProviderChart: ComponentType<{ report: ProviderReport; onSee?(): void }>;
  ProviderTable: ComponentType<{ report: ProviderReport }>;
  providerCsv(report: ProviderReport): (string | number | null)[][];
};

const figures = (f: Partial<UsageFigures> = {}): UsageFigures => ({ cost: 0, apiEquivalent: 0, unknownCost: 0, tokens: 0, runs: 1, avgCost: 0, ...f });
const provider = (key: string, label: string, f: Partial<UsageFigures>, models: ProviderUsage["models"]): ProviderUsage => ({ key, label, ...figures(f), models });
const START = Date.UTC(2026, 5, 10);
const report = (rows: ProviderUsage[], values: Record<string, number> = {}): ProviderReport => ({ series: { bucket: "day", keys: rows.map((r) => r.key), points: [{ start: START, values }] }, rows });

const table = (r: ProviderReport) => renderToStaticMarkup(createElement(ProviderTable, { report: r }));
const chart = (r: ProviderReport, onSee?: () => void) => renderToStaticMarkup(createElement(ProviderChart, { report: r, onSee }));
/** Each body row's cells, as text. */
const cells = (html: string) => [...html.matchAll(/<tr class="spend-(?:provider|model)">(.*?)<\/tr>/g)].map((m) => [...m[1]!.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((c) => c[1]!.replace(/<[^>]+>/g, "")));

const cc = provider("cc", "Claude Code", { cost: 3, apiEquivalent: 3, tokens: 1500, runs: 2, avgCost: 1.5 }, [
  { model: "big", ...figures({ cost: 3, apiEquivalent: 3, tokens: 1500, avgCost: 3 }) },
  { model: "free", ...figures() },
]);
const old = provider("old", "old (removed)", { unknownCost: 2, runs: 2, prev: null }, [{ model: null, ...figures({ unknownCost: 2, runs: 2, prev: null }) }]);

describe("the AI provider table", () => {
  it("lists providers with their models, and tells an unknown cost from a zero", () => {
    expect(cells(table(report([cc, old])))).toEqual([
      ["Claude Code", "$3.00", "$3.00", "1.5k", "2", "$1.50", ""],
      ["big", "$3.00", "$3.00", "1.5k", "1", "$3.00", ""],
      ["free", "$0.0000", "", "0", "1", "$0.0000", ""],
      ["old (removed)", "—", "", "0", "2new", "—", "2"],
      ["(no model recorded)", "—", "", "0", "2new", "—", "2"],
    ]);
  });

  it("says when there are no calls", () => {
    const html = table(report([]));
    expect(html).toContain("No AI calls in this range.");
    expect(html).not.toContain("<table");
  });
});

describe("the Cost by AI provider chart", () => {
  it("names providers and notes API-equivalent and unknown costs", () => {
    const html = chart(report([cc, old], { cc: 3 }));
    expect(html).toContain('aria-label="Cost by AI provider"');
    expect(html).toContain("Claude Code");
    expect(html).toContain("$3.00 of this is API-equivalent, not billed. 2 calls with cost unknown aren&#x27;t in this chart.");
    expect(html).not.toContain("See providers and models");
    expect(chart(report([cc], { cc: 3 }), () => {})).toContain("See providers and models");
  });

  it("keeps the unknown-cost note when no cost is known, and has no notes when none apply", () => {
    const one = provider("x", "X", { unknownCost: 1 }, []);
    const html = chart(report([one]));
    expect(html).toContain("No cost recorded in this range.");
    expect(html).toContain("1 call with cost unknown isn&#x27;t in this chart.");
    expect(html).not.toContain("API-equivalent");
    const billed = chart(report([provider("x", "X", { cost: 1 }, [])], { x: 1 }));
    expect(billed).not.toContain("API-equivalent");
    expect(billed).not.toContain("cost unknown");
  });
});

describe("the AI provider CSV", () => {
  it("has a line per provider and model, no subtotals, then the series", () => {
    expect(providerCsv(report([cc, old], { cc: 3 }))).toEqual([
      ["provider_id", "provider", "model", "cost_usd", "api_equivalent_usd", "calls_with_unknown_cost", "tokens", "runs", "avg_cost_usd"],
      ["cc", "Claude Code", "big", "3.000000", "3.000000", 0, 1500, 1, "3.000000"],
      ["cc", "Claude Code", "free", "0.000000", "0.000000", 0, 0, 1, "0.000000"],
      ["old", "old (removed)", null, "0.000000", "0.000000", 2, 0, 2, "0.000000"],
      [],
      ["bucket_start", "cc", "old"],
      ["2026-06-10T00:00:00.000Z", "3.000000", "0.000000"],
    ]);
  });
});
