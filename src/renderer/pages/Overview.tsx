import { useState } from "react";
import { type AttentionGroup, type RunsList, type UsageSummary, type WorkGrid } from "../../shared/ui";
import { Err, Loading } from "../components";
import { age, call, cls, LIVE, money, tokens, useCall, useNav, useNow, useProject, type ProjectScope } from "../lib";
import { FirstRun } from "./home/FirstRun";
import { PipelineRows } from "./home/PipelineRows";
import { ProjectNote, ProjectTag, useProjectTotals } from "./home/ProjectNote";
import { dayStart } from "./spend/range";
import "./home/home.css";

/**
 * Home: what needs the owner first (approvals, checks, failures: one row and one action each),
 * then the pipelines with work in flight (with their Start/Stop) and its stages (cells flash when their count changes:
 * green when work leaves, blue when it arrives, red on a failure), what is running now, and
 * today's spend in one line. Until a pipeline has run for the first time, the first-run steps come
 * first (alone while there is no pipeline and no provider).
 * With a project chosen in the side menu, all of it covers that project's pipelines only; problems
 * that belong to no pipeline (a provider signed out, a shared budget) still show.
 */

interface Problem {
  key: string;
  at: number;
  text: string;
  /** A signed-out provider that can open its own sign-in. */
  signIn?: boolean;
}


export function Overview() {
  const grid = useCall<WorkGrid>("work.grid", {}, LIVE, 60_000);
  const problems = useCall<Problem[]>("engine.attention", {}, LIVE, 60_000);
  const providers = useCall<unknown[]>("provider.list", {}, ["config.changed", "app.ready"]);
  const runs = useCall<RunsList>("runs.list", { limit: 1 }, ["work.changed", "app.ready"], 30_000);
  // Whether anything has ever run: until then Home shows how to get there.
  const ever = useCall<unknown[]>("work.list", { limit: 1 }, ["work.changed", "app.ready"]);
  const project = useProject();
  // Which budget a "budget" problem is about, to leave out other projects' (only asked for when a project is chosen).
  const budgets = useCall<{ budgets: BudgetRow[] }>(project.id ? "budgets.list" : null, {}, ["config.changed", "app.ready"]);
  const mine = useProjectTotals(grid.data?.rows);
  const nav = useNav();
  const now = useNow();

  if (grid.error && !grid.data) return <section className="card bad">Engine error: {grid.error}</section>;
  if (!grid.data || (!grid.data.rows.length && !providers.data && !providers.error)) return <Loading />;
  // First run is about the whole app: an empty project doesn't bring it back.
  if (!grid.data.rows.length && providers.data && !providers.data.length) return <FirstRun provider={false} pipeline={false} />;
  const starting = ever.data?.length === 0 && providers.data ? <FirstRun provider={providers.data.length > 0} pipeline={grid.data.rows.length > 0} /> : null;
  const scoped = !!project.id;
  const g = scoped ? { ...grid.data, rows: grid.data.rows.filter((r) => project.has(r.pipeline)), attention: scopeAttention(grid.data.attention, project) } : grid.data;
  const t = mine ?? g.totals;
  const sys = scoped ? (problems.data ?? []).filter((p) => inProject(p, project, budgets.data?.budgets)) : (problems.data ?? []);
  const healthy = !sys.length && !g.attention.length;
  const running = (runs.data?.running ?? []).filter((x) => project.has(x.pipeline));

  if (scoped && !g.rows.length)
    return (
      <div className="home" data-testid="home">
        <ProjectNote />
        {sys.length > 0 && (
          <section className="home-section">
            <h2 className="cap">Needs attention</h2>
            <ul className="home-rows">
              {sys.map((p) => (
                <SystemRow key={p.key} p={p} />
              ))}
            </ul>
          </section>
        )}
        <p className="dim" data-testid="home-empty-project">
          No pipelines in {project.name} yet. <button onClick={() => nav.go("pipelines")}>Open Pipelines</button>
        </p>
      </div>
    );

  return (
    <div className="home" data-testid="home">
      <ProjectNote />
      <Err error={grid.error} />
      {starting}
      <p className="home-totals mono small" data-testid="overview-totals">
        <button className="link" onClick={() => nav.go("work", { active: "1" })}>
          <b data-testid="ov-active">{t.active}</b> active
        </button>
        <span aria-hidden="true">·</span>
        <button className={cls("link", t.needsYou > 0 && "warn")} onClick={() => nav.go("needs")}>
          <b>{t.needsYou}</b> need you
        </button>
        <span aria-hidden="true">·</span>
        <button className={cls("link", t.failed24h > 0 && "bad")} onClick={() => nav.go("work", { stage: "failed", recent: "1" })}>
          <b>{t.failed24h}</b> failed in 24 hours
        </button>
        <span aria-hidden="true">·</span>
        <button className="link" onClick={() => nav.go("work", { stage: "done", recent: "1" })}>
          <b>{t.done24h ?? "…"}</b> done in 24 hours
        </button>
      </p>

      <section className="home-section">
        <h2 className="cap">Needs attention</h2>
        {healthy ? (
          <p className="quiet healthy" data-testid="healthy">
            ✓ Nothing needs you. Everything else is healthy.
          </p>
        ) : (
          <>
            {sys.length > 0 && (
              <ul className="home-rows">
                {sys.map((p) => (
                  <SystemRow key={p.key} p={p} />
                ))}
              </ul>
            )}
            {g.attention.map((a) => (
              <AttentionRows key={a.key} a={a} now={now} gridAt={g.at} onDone={() => void grid.reload()} />
            ))}
          </>
        )}
      </section>

      <section className="home-section">
        <h2 className="cap">Active pipelines</h2>
        <PipelineRows activeOnly />
      </section>

      {running.length > 0 && (
        <section className="home-section">
          <h2 className="cap">Running now</h2>
          <ul className="home-rows mono small" data-testid="home-running">
            {running.map((x) => (
              <li key={x.workId}>
                <span className="dim home-id">#{x.workId}</span>
                <button className="link home-title" onClick={() => nav.go("work", { id: String(x.workId) })}>
                  {x.title}
                </button>
                <ProjectTag pipeline={x.pipeline} />
                <span>{x.stage}</span>
                <span className="dim">{x.worker}</span>
                <span className="dim">{age(now - x.startedAt)}</span>
                <span>{money(x.costSoFar)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <SpendLine />
    </div>
  );
}

interface BudgetRow {
  id: string;
  scope: string;
  target?: string;
  period: string;
  limitUsd: number;
  enabled: boolean;
  spent: number;
  state: string;
}

/** Whether a problem tied to no work item still concerns the chosen project. */
function inProject(p: Problem, project: ProjectScope, budgets: BudgetRow[] | undefined) {
  const [kind, id] = p.key.split(":");
  // An intake belongs to its pipeline.
  if (kind === "intake") return project.has(id);
  if (kind === "budget") {
    // Another project's budget, or one of its pipelines', isn't this project's trouble; shared ones are.
    const b = budgets?.find((x) => x.id === p.key.slice("budget:".length));
    if (b?.scope === "project") return b.target === project.id;
    if (b?.scope === "pipeline") return project.has(b.target);
  }
  return true;
}

/** Each cause's title, counted again for the items left after filtering. */
const CAUSE: Record<AttentionGroup["kind"], (n: number) => string> = {
  failed: (n) => `${n} failed ${n === 1 ? "item" : "items"} this week`,
  approvals: (n) => `${n} ${n === 1 ? "approval" : "approvals"} waiting`,
  questions: (n) => `${n} ${n === 1 ? "question" : "questions"} for you`,
  costly: (n) => `${n} costing far more than usual`,
};

/** The causes of trouble with only the chosen project's items; a cause with none left goes. */
function scopeAttention(groups: AttentionGroup[], project: ProjectScope): AttentionGroup[] {
  return groups.flatMap((a) => {
    const items = a.items.filter((i) => project.has(i.pipeline));
    if (!items.length) return [];
    return [items.length === a.items.length ? a : { ...a, items, title: CAUSE[a.kind]?.(items.length) ?? a.title }];
  });
}

/** Today's spend in one line (the chosen project's, when one is chosen); the whole line opens Spend. */
function SpendLine() {
  const nav = useNav();
  const project = useProject();
  // The window is the whole of today, so the arguments only change at midnight.
  const from = dayStart(useNow(60_000));
  const u = useCall<UsageSummary>(
    "usage.summary",
    { from, to: dayStart(from, 1), by: "pipeline", stack: "pipeline", compare: null, tzOffsetMin: -new Date().getTimezoneOffset(), project: project.id ?? undefined },
    ["work.changed", "app.ready"],
    60_000,
  );
  const b = useCall<{ budgets: BudgetRow[] }>("budgets.list", {}, ["config.changed", "app.ready", "work.changed"]);
  if (!u.data) return null;
  const t = u.data.totals;
  // The limit beside the figure is the one that figure counts toward: the project's own day budget, or the app's.
  const day = b.data?.budgets.find((x) => x.enabled && x.period === "day" && (project.id ? x.scope === "project" && x.target === project.id : x.scope === "app"));
  return (
    <button className="home-spend mono small" onClick={() => nav.go("usage")} data-testid="home-spend">
      <span className="home-spend-label">Today</span>
      <b className={cls(day?.state === "over" && "bad", day?.state === "warn" && "warn-text")}>{money(t.cost)}</b>
      {day && <span className="dim">of {money(day.limitUsd)}</span>}
      <span className="dim">
        · {t.runs} AI call{t.runs === 1 ? "" : "s"} · {tokens(t.tokens)} tokens
        {t.apiEquivalent > 0 ? ` · ${money(t.apiEquivalent)} of it API-equivalent, not billed` : ""}
        {t.unknownCost ? ` · ${t.unknownCost} with cost unknown` : ""}
      </span>
      <span className="grow" />
      <span className="home-spend-go">Spend →</span>
    </button>
  );
}

function SystemRow({ p }: { p: Problem }) {
  const nav = useNav();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [kind, id] = p.key.split(":");
  const signIn = async () => {
    setBusy(true);
    setErr(null);
    try {
      const st = await call<{ ok: boolean; detail?: string }>("provider.sign-in", { name: id });
      if (!st.ok) setErr(`Still not signed in: ${st.detail ?? "unknown"}`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const action =
    kind === "provider" && p.signIn
      ? { label: busy ? "Waiting for the sign-in window…" : "Sign in", go: () => void signIn() }
      : kind === "provider"
        ? { label: "Enter key", go: () => nav.go("settings", { tab: "ai", view: "accounts", id }) }
        : kind === "intake"
      ? { label: "Open pipeline", go: () => nav.go("pipelines", { id }) }
      : kind === "limit"
        ? { label: "Open provider", go: () => nav.go("settings", { tab: "ai", view: "accounts", id }) }
        : kind === "model"
          ? { label: "Open models", go: () => nav.go("settings", { tab: "ai", view: "jobs" }) }
          : null;
  return (
    <li data-testid={`attention-system-${kind}`}>
      <span className="home-dot red" aria-hidden="true" />
      <span className="home-title">
        {p.text}
        {kind === "intake" && <ProjectTag pipeline={id} />}
      </span>
      {action && (
        <button disabled={busy} onClick={action.go}>
          {action.label}
        </button>
      )}
      <Err error={err} />
    </li>
  );
}

/** Where a row of each kind of trouble leads, and what its one button says. */
const ROW: Record<AttentionGroup["kind"], { page: "needs" | "work"; label: string }> = {
  approvals: { page: "needs", label: "Review" },
  questions: { page: "needs", label: "Answer" },
  failed: { page: "work", label: "Retry" },
  costly: { page: "work", label: "Open" },
};

/** One cause of trouble: a row per work item, each a link into Work with one action. */
function AttentionRows({ a, now, gridAt, onDone }: { a: AttentionGroup; now: number; gridAt: number; onDone(): void }) {
  const nav = useNav();
  const [err, setErr] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<number | null>(null);
  const shown = a.items.slice(0, 5);
  const row = ROW[a.kind] ?? { page: "work", label: "Open" };
  const open = (id: number) => nav.go(row.page, { id: String(id) });
  const retry = async (id: number) => {
    setRetrying(id);
    setErr(null);
    try {
      await call("work.retry", { id });
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setRetrying(null);
    }
  };
  return (
    <ul className="home-rows" data-testid={`attention-${a.kind}`} aria-label={a.title}>
      {shown.map((i) => (
        <li key={`${i.id}-${i.detail ?? ""}`} data-testid={`attention-item-${i.id}`}>
          <span className={cls("home-dot", a.severity)} aria-hidden="true" />
          <span className="mono dim home-id">#{i.id}</span>
          <span className="home-title">
            <button className="link" onClick={() => open(i.id)}>
              {i.title}
            </button>
            <span className="dim" title={i.detail ?? a.title}>
              {" · "}
              {i.detail ?? a.title}
            </span>
            <ProjectTag pipeline={i.pipeline} />
          </span>
          <span className="mono small dim">{age(i.ageMs + Math.max(0, now - gridAt))}</span>
          <button disabled={retrying !== null} onClick={() => (a.kind === "failed" ? void retry(i.id) : open(i.id))} aria-label={`${row.label} #${i.id} ${i.title}`}>
            {retrying === i.id ? "Retrying…" : row.label}
          </button>
        </li>
      ))}
      {a.items.length > shown.length && (
        <li>
          <span className="home-dot" aria-hidden="true" />
          <button className="link" onClick={() => (a.action.page === "needs" ? nav.go("needs") : nav.go("work", (a.action.filter ?? {}) as Record<string, string>))}>
            and {a.items.length - shown.length} more: {a.title}
          </button>
        </li>
      )}
      {err && (
        <li>
          <Err error={err} />
        </li>
      )}
    </ul>
  );
}
