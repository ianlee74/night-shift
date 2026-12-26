import { STAGE_LABELS } from "../../../shared/ui";
import { cls } from "../../lib";
import type { StepRun } from "./types";

/** An item's stage as a badge, and the colour and words for how a step run ended. */

export function StageBadge({ stage, running }: { stage: string; running?: boolean }) {
  const c = stage === "needs_you" ? "amber" : stage === "failed" ? "red" : stage === "done" ? "ok" : "";
  return (
    <span className={cls("badge", c)}>
      {STAGE_LABELS[stage] ?? stage}
      {running && stage !== "running" ? " · running" : ""}
    </span>
  );
}

/** How a run ended, as a colour class shared by the step bar, the balls and the pills. */
export const tone = (status: string) => (status === "error" ? "bad" : status === "running" ? "run" : status === "needs_you" || status === "waiting" ? "warn" : status === "skipped" ? "skip" : "ok");

export const pillClass = (status: string) => (status === "error" ? "red" : status === "ok" ? "ok" : status === "needs_you" || status === "waiting" ? "amber" : status === "running" ? "run" : status === "skipped" ? "skip" : "");

export const pillText = (r: StepRun) => (r.status === "skipped" ? "skipped (turned off)" : (r.output ?? r.status.replace("_", " ")));
