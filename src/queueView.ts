import type { Overview, QueueItem, QueueJob } from "./overview.js";
import { orderQueue } from "./queue.js";
import type { Store } from "./store.js";

/**
 * The Overview's queue lists: the cached GitHub listing put in the owner's order (kept on this
 * machine), with each ticket's state. Only "queued" tickets can be started now.
 */

export type QueueStatus = "queued" | "running" | "waiting" | "assigned" | "question" | "has-pr";

export interface QueueRow extends QueueItem {
  status: QueueStatus;
  /** Who it's assigned to, or why it isn't startable. */
  note: string;
}

const RUN_JOB: Record<QueueJob, string> = { triage: "triage", implementation: "implement" };

export function queueRows(store: Store, project: string, job: QueueJob, items: QueueItem[]): QueueRow[] {
  const runs = new Map(
    store
      .activeRuns()
      .filter((r) => r.job === RUN_JOB[job] && r.ticket)
      .map((r) => [r.ticket!.toLowerCase(), r.status]),
  );
  return orderQueue(items, store.queueOrder(project, job)).map((i): QueueRow => {
    const run = runs.get(i.ref.toLowerCase());
    if (run === "running") return { ...i, status: "running", note: "Running here" };
    if (run) return { ...i, status: "waiting", note: "A run here is waiting (question, review or a blocker)" };
    if (i.hasPr) return { ...i, status: "has-pr", note: "Has an open PR" };
    if (i.question) return { ...i, status: "question", note: "Waiting on an answer" };
    if (i.assignees.length) return { ...i, status: "assigned", note: `Assigned to ${i.assignees.join(", ")}` };
    return { ...i, status: "queued", note: "" };
  });
}

/** The overview with each project's queues ordered and given a state. */
export function withQueueRows(store: Store, ov: Overview | null) {
  if (!ov) return ov;
  return {
    ...ov,
    projects: ov.projects.map((p) => ({
      ...p,
      queues: {
        triage: queueRows(store, p.repo, "triage", p.queues.triage),
        implementation: queueRows(store, p.repo, "implementation", p.queues.implementation),
      },
    })),
  };
}
