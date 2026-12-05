import { Empty, Err, Loading } from "../components";
import { age, cls, useCall, useNav, useNow } from "../lib";
import { VerifyCard, type VerifyCheck } from "./Work";

/**
 * Verify: work stopped after its build for you to check by hand (the builder's verify setting, or
 * the builder asked), each with its checklist, preview, folder and session; then delivered work
 * still being followed up.
 */

type Check = VerifyCheck & {
  id: number;
  title: string;
  pipeline: string | null;
  since: number;
};

interface WorkItem {
  id: number;
  pipeline: string;
  title: string;
  type: string | null;
  stageSince: number;
}

export function Verify() {
  const nav = useNav();
  const list = useCall<WorkItem[]>("work.list", {
    stage: "monitoring",
    limit: 200,
  });
  const checks = useCall<Check[]>("verify.list", {});
  const now = useNow();
  if (list.error) return <Err error={list.error} />;
  if (checks.error) return <Err error={checks.error} />;
  if (!list.data || !checks.data) return <Loading />;
  return (
    <div className="stack">
      <section className="card" data-testid="verify-checks">
        <h2>Waiting for your check</h2>
        {!checks.data.length && (
          <Empty>Nothing is waiting for you to check.</Empty>
        )}
      </section>
      {[...checks.data]
        .sort((a, b) => a.since - b.since)
        .map((c) => (
          <div key={c.id} className="stack">
            <div className="row need-head">
              <button
                className="link"
                onClick={() => nav.go("work", { id: String(c.id) })}
              >
                #{c.id} {c.title}
              </button>
              <span className="dim small">{c.pipeline}</span>
              <span className="grow" />
              <span
                className={cls(
                  "badge",
                  now - c.since > 24 * 3600_000 ? "red" : "amber",
                )}
              >
                waiting {age(now - c.since)}
              </span>
            </div>
            <VerifyCard
              id={c.id}
              v={c}
              onDone={() => (checks.reload(), list.reload())}
            />
          </div>
        ))}
      <section className="card">
        <h2>Delivered, being followed up</h2>
        {!list.data.length ? (
          <Empty>Nothing delivered is being followed up.</Empty>
        ) : (
          <table className="list" data-testid="verify-list">
            <thead>
              <tr>
                <th>Work</th>
                <th>Pipeline</th>
                <th>Kind</th>
                <th className="num">Delivered</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((w) => (
                <tr
                  key={w.id}
                  className="click"
                  onClick={() => nav.go("work", { id: String(w.id) })}
                >
                  <td>
                    #{w.id} {w.title}
                  </td>
                  <td>{w.pipeline}</td>
                  <td>{w.type}</td>
                  <td className="num">{age(now - w.stageSince)} ago</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
