import { useSyncExternalStore } from "react";
import { ConfirmDialog } from "./components";
import { leaveQuestion, watchUnsaved } from "./unsaved";

/** "Leave without saving?": shown once by the shell, whatever asked (see unsaved.ts). */
export function LeaveDialog() {
  const q = useSyncExternalStore(watchUnsaved, leaveQuestion);
  if (!q) return null;
  return (
    <ConfirmDialog title="Leave without saving?" confirm="Leave without saving" keep="Stay" onConfirm={() => q.answer(true)} onClose={() => q.answer(false)} testId="leave-dialog">
      <p>These have changes that aren't saved. Leaving drops them:</p>
      <ul>
        {q.labels.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    </ConfirmDialog>
  );
}
