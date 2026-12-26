import { useState } from "react";
import { cls, useNav } from "../lib";
import { rove } from "../roving";
import { ProjectNote } from "./home/ProjectNote";
import { ApiUsage } from "./spend/ApiUsage";
import { Calls } from "./spend/Calls";
import { Providers } from "./spend/Providers";
import { Summary } from "./spend/Summary";
import type { RangeState } from "./spend/shared";
import "./spend/spend.css";

/**
 * Spend: what the AI cost and how connections were used. "Summary" has the totals, cost over time
 * (by pipeline or model, and by AI provider), the breakdown and the budgets; "AI providers" lists
 * each provider with its models; "AI calls" lists every call with its model, tokens, cost and
 * transcript; "API usage" counts calls to connections (tool calls, trigger checks, blocker lookups).
 * Opened as page `usage` it starts on Summary, as `runs` on AI calls (the calls read
 * `params.pipeline`); `params.tab` "providers", "calls" or "api" opens that tab. Each tab keeps its
 * own range, but Summary's provider chart opens AI providers on Summary's. With a project chosen in
 * the side menu, all four cover that project only.
 */

const TABS = [
  { id: "summary", label: "Summary" },
  { id: "providers", label: "AI providers" },
  { id: "calls", label: "AI calls" },
  { id: "api", label: "API usage" },
] as const;
type Tab = (typeof TABS)[number]["id"];

export function Spend() {
  const nav = useNav();
  const [tab, setTab] = useState<Tab>(nav.page === "runs" || nav.params.tab === "calls" ? "calls" : nav.params.tab === "api" ? "api" : nav.params.tab === "providers" ? "providers" : "summary");
  // Summary's range, when AI providers was opened from its chart; a tab pressed starts at the defaults.
  const [start, setStart] = useState<RangeState>();
  const press = (t: Tab) => {
    setStart(undefined);
    setTab(t);
  };
  const seeProviders = (r: RangeState) => {
    setStart(r);
    setTab("providers");
  };
  return (
    <div className="spend-page" data-testid="spend">
      <ProjectNote />
      <div className="tabs" role="tablist" aria-label="Spend" onKeyDown={(e) => rove(e, "tab")}>
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={t.id === tab} tabIndex={t.id === tab ? 0 : -1} className={cls("tab", t.id === tab && "on")} data-testid={`spend-tab-${t.id}`} onClick={() => press(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === "summary" ? <Summary onCalls={() => press("calls")} onProviders={seeProviders} /> : tab === "providers" ? <Providers start={start} /> : tab === "calls" ? <Calls /> : <ApiUsage />}
    </div>
  );
}
