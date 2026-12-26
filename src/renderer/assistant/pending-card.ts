import type { Action, NewEntry, Pending, PlanLink } from "./entries";
import { exec } from "./exec";
import { showArgs } from "./PendingCards";

/** What the card that waits for an answer does: run a command, or cancel a work item. */
export function pendingCard({ pending, setPending, add, note, openWork }: {
  pending: Pending | null;
  setPending(p: Pending | null): void;
  add(e: NewEntry): unknown;
  note(text: string, tone?: "bad" | "ok", actions?: Action[]): void;
  openWork(id: number): Action;
}) {
  const runEngine = async (cmd: string, args: Record<string, unknown>) => {
    const value = await exec(cmd, args);
    add({ kind: "result", title: `${cmd}${showArgs(args)}`, value });
  };

  const confirm = () => {
    const p = pending;
    if (!p || p.type !== "run") return;
    setPending(null);
    void runEngine(p.cmd, p.args).catch((e) => note((e as Error).message, "bad"));
  };
  const cancel = () => {
    if (!pending) return;
    note(pending.type === "cancel" ? `Kept #${pending.id}; nothing was cancelled.` : "Not run.");
    setPending(null);
  };
  const chooseCancel = () => {
    const p = pending;
    if (!p || p.type !== "cancel") return;
    setPending(null);
    exec<{ manual?: PlanLink[] }>("work.cancel", { id: p.id, [p.after]: true })
      .then((r) => {
        const manual = r?.manual ?? [];
        const head =
          p.after === "retry"
            ? `Cancelled #${p.id}. Undoing what was done for it; then ${p.pipeline} can take it in again at its next check, if its source still matches.`
            : `Cancelled #${p.id}. Undoing what was done for it; ${p.pipeline} won't take its source in again.`;
        const rest = manual.length ? `\n\nCheck these by hand: ${manual.map((m) => `${m.role ?? "link"} ${m.title ?? m.ref}`).join("; ")}.` : "";
        note(head + rest, "ok", [openWork(p.id)]);
      })
      .catch((e) => note((e as Error).message, "bad"));
  };

  return { runEngine, confirm, cancel, chooseCancel };
}
