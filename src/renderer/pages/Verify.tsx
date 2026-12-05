import { Empty, Err, Loading } from "../components";
import { age, useCall, useNav, useNow } from "../lib";

/**
 * Verify (thin): delivered work that's being followed up, for you to check. There is no separate
 * verify stage yet, so this lists the items in Following up; an empty state otherwise.
 */

interface WorkItem {
  id: number;
  pipeline: string;
  title: string;
  type: string | null;
  stageSince: number;
}

export function Verify() {
  const nav = useNav();
  const list = useCall<WorkItem[]>("work.list", { stage: "monitoring", limit: 200 });
  const now = useNow();
  if (list.error) return <Err error={list.error} />;
  if (!list.data) return <Loading />;
  return (
    <section className="card">
      <h2>Delivered, being followed up</h2>
      {!list.data.length ? (
        <Empty>Nothing to verify right now.</Empty>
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
              <tr key={w.id} className="click" onClick={() => nav.go("work", { id: String(w.id) })}>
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
  );
}
