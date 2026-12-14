import { useState } from "react";
import { cls, useNav } from "../lib";
import { ProjectNote } from "./home/ProjectNote";
import { ApiUsage } from "./spend/ApiUsage";
import { Calls } from "./spend/Calls";
import { Summary } from "./spend/Summary";
import "./spend/spend.css";

/**
 * Spend: what the AI cost and how connections were used. "Summary" has the totals, cost over time,
 * the breakdown and the budgets; "AI calls" lists every call with its model, tokens, cost and
 * transcript; "API usage" counts calls to connections (tool calls, trigger checks, blocker lookups).
 * Opened as page `usage` it starts on Summary, as `runs` on AI calls (the calls read
 * `params.pipeline`); `params.tab` "calls" or "api" opens that tab. With a project chosen in the
 * side menu, all three cover that project's pipelines only.
 */

const TABS = [
  { id: "summary", label: "Summary" },
  { id: "calls", label: "AI calls" },
  { id: "api", label: "API usage" },
] as const;
type Tab = (typeof TABS)[number]["id"];

export function Spend() {
  const nav = useNav();
  const [tab, setTab] = useState<Tab>(nav.page === "runs" || nav.params.tab === "calls" ? "calls" : nav.params.tab === "api" ? "api" : "summary");
  return (
    <div className="spend-page" data-testid="spend">
      <ProjectNote />
      <div className="tabs" role="tablist" aria-label="Spend">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={t.id === tab} className={cls("tab", t.id === tab && "on")} data-testid={`spend-tab-${t.id}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === "summary" ? <Summary onCalls={() => setTab("calls")} /> : tab === "calls" ? <Calls /> : <ApiUsage />}
    </div>
  );
}
