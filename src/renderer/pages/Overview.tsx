import { useEffect, useRef, useState } from "react";
import { STAGE_LABELS, type AttentionGroup, type GridStage, type WorkGrid } from "../../shared/ui";
import { Err, Loading } from "../components";
import { age, call, cls, LIVE, useCall, useNav, useNow } from "../lib";

/**
 * Overview (home, attention first): totals, Needs attention (worst first, one action each), and
 * the pipelines × stages grid. Cells flash when their count changes: green when work leaves, blue
 * when it arrives, red on a failure (static outlines under reduced motion).
 */

interface Problem {
  key: string;
  at: number;
  text: string;
  /** A signed-out provider that can open its own sign-in. */
  signIn?: boolean;
}

type Flash = "in" | "out" | "bad";

export function Overview() {
  const grid = useCall<WorkGrid>("work.grid", {}, LIVE, 60_000);
  const problems = useCall<Problem[]>("engine.attention", {}, LIVE, 60_000);
  const nav = useNav();
  const now = useNow();
  const flash = useFlashes(grid.data);

  if (grid.error) return <section className="card bad">Engine error: {grid.error}</section>;
  if (!grid.data) return <Loading />;
  const g = grid.data;
  const t = g.totals;
  const sys = problems.data ?? [];
  const healthy = !sys.length && !g.attention.length;

  return (
    <div className="stack">
      <section className="card totals" data-testid="overview-totals">
        <button className="link total" onClick={() => nav.go("work", { active: "1" })}>
          <b data-testid="ov-active">{t.active}</b>active
        </button>
        <button className={cls("link total", t.needsYou > 0 && "warn")} onClick={() => nav.go("needs")}>
          <b>{t.needsYou}</b>need you
        </button>
        <button className={cls("link total", t.failed24h > 0 && "bad")} onClick={() => nav.go("work", { stage: "failed" })}>
          <b>{t.failed24h}</b>failed today
        </button>
        <span className="total">
          <b>{t.done24h}</b>done today
        </span>
      </section>

      {healthy ? (
        <p className="quiet healthy" data-testid="healthy">
          ✓ Everything else is healthy.
        </p>
      ) : (
        <section className="card">
          <h2>Needs attention</h2>
          <ul className="attention">
            {sys.map((p) => (
              <SystemRow key={p.key} p={p} />
            ))}
            {g.attention.map((a) => (
              <AttentionRow key={a.key} a={a} now={now} gridAt={g.at} onDone={() => void grid.reload()} />
            ))}
          </ul>
        </section>
      )}

      <section className="card">
        <h2>Pipelines</h2>
        {!g.rows.length ? (
          <p className="dim">
            No pipelines yet.{" "}
            <button className="link" onClick={() => nav.go("pipelines")}>
              Add one from a template
            </button>
            .
          </p>
        ) : (
          <div className="grid-wrap">
            <table className="stage-grid" data-testid="stage-grid">
              <thead>
                <tr>
                  <th />
                  {g.stages.map((s) => (
                    <th key={s}>{STAGE_LABELS[s]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {g.rows.map((r) => (
                  <tr key={r.pipeline}>
                    <th className="pl" scope="row">
                      <button className="link" onClick={() => nav.go("pipelines", { id: r.pipeline })}>
                        {r.name}
                      </button>
                      {!r.automation && <div className="dim small">automation off</div>}
                    </th>
                    {g.stages.map((s) => (
                      <td key={s}>
                        <Cell
                          stage={s}
                          c={r.cells[s]}
                          now={now}
                          flash={flash[`${r.pipeline}:${s}`]}
                          testid={`cell-${r.pipeline}-${s}`}
                          open={() => (s === "needs_you" ? nav.go("needs", { pipeline: r.pipeline }) : nav.go("work", { pipeline: r.pipeline, stage: s }))}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function Cell({ stage, c, now, flash, open, testid }: { stage: GridStage; c: WorkGrid["rows"][number]["cells"][GridStage]; now: number; flash?: Flash; open(): void; testid: string }) {
  const label = `${STAGE_LABELS[stage]}: ${c.count}${c.oldestSince ? `, oldest ${age(now - c.oldestSince)}` : ""}`;
  if (!c.count)
    return (
      <div className={cls("cell zero", flash && `flash-${flash}`)} data-testid={testid} data-count={0} aria-label={label}>
        <span className="n">0</span>
      </div>
    );
  return (
    <button className={cls("cell", c.state !== "normal" && c.state, flash && `flash-${flash}`)} data-testid={testid} data-count={c.count} onClick={open} title={label} aria-label={label}>
      <span className="n">{c.count}</span>
      {c.oldestSince && <span className="old">{age(now - c.oldestSince)}</span>}
    </button>
  );
}

/** Which cells changed since the last grid: count down → green, up → blue, failed up → red. */
function useFlashes(g: WorkGrid | null) {
  const prev = useRef(new Map<string, number>());
  const [flash, setFlash] = useState<Record<string, Flash>>({});
  useEffect(() => {
    if (!g) return;
    const next: Record<string, Flash> = {};
    for (const r of g.rows)
      for (const s of g.stages) {
        const k = `${r.pipeline}:${s}`;
        const was = prev.current.get(k);
        const n = r.cells[s].count;
        if (was !== undefined && was !== n) next[k] = n > was ? (s === "failed" ? "bad" : "in") : "out";
        prev.current.set(k, n);
      }
    if (!Object.keys(next).length) return;
    setFlash(next);
    const t = setTimeout(() => setFlash({}), 1300);
    return () => clearTimeout(t);
  }, [g]);
  return flash;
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
        ? { label: "Enter key", go: () => nav.go("settings", { tab: "providers", id }) }
        : kind === "intake"
      ? { label: "Open pipeline", go: () => nav.go("pipelines", { id }) }
      : kind === "limit"
        ? { label: "Open provider", go: () => nav.go("settings", { tab: "providers", id }) }
        : kind === "model"
          ? { label: "Open models", go: () => nav.go("settings", { tab: "models" }) }
          : null;
  return (
    <li className="red">
      <div className="row">
        <span>{p.text}</span>
        <span className="grow" />
        {action && (
          <button disabled={busy} onClick={action.go}>
            {action.label}
          </button>
        )}
      </div>
      <Err error={err} />
    </li>
  );
}

function AttentionRow({ a, now, gridAt, onDone }: { a: AttentionGroup; now: number; gridAt: number; onDone(): void }) {
  const nav = useNav();
  const [err, setErr] = useState<string | null>(null);
  const shown = a.items.slice(0, 5);
  const retry = async (id: number) => {
    try {
      await call("work.retry", { id });
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <li className={a.severity} data-testid={`attention-${a.kind}`}>
      <div className="row">
        <b>{a.title}</b>
        <span className="grow" />
        <button onClick={() => (a.action.page === "needs" ? nav.go("needs") : nav.go("work", (a.action.filter ?? {}) as Record<string, string>))}>{a.action.label}</button>
      </div>
      <ul className="items">
        {shown.map((i) => (
          <li key={`${i.id}-${i.detail ?? ""}`}>
            <button className="link" onClick={() => nav.go("work", { id: String(i.id) })}>
              #{i.id} {i.title}
            </button>
            <span className="dim detail" title={i.detail}>
              {i.detail}
            </span>
            <span className="dim">{age(i.ageMs + Math.max(0, now - gridAt))}</span>
            {a.kind === "failed" && (
              <button className="ghost" onClick={() => void retry(i.id)}>
                Retry
              </button>
            )}
          </li>
        ))}
        {a.items.length > shown.length && <li className="dim">and {a.items.length - shown.length} more</li>}
      </ul>
      <Err error={err} />
    </li>
  );
}
