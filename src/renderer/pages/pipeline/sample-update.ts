/** Update available: the texts and rules the Pipelines list, Home and the canvas share (the work is the host's: pipeline.upgrade). */

/** What the host says about a newer version of a pipeline's sample (`update` of pipeline.overview and pipeline.update-status). */
export interface SampleUpdate {
  sample: string;
  title: string;
  /** The version the pipeline was made from; null when it wasn't tracked (made before this feature). */
  from: number | null;
  to: number;
  /** Whether Upgrade can work in place; false: only New from latest. */
  upgrade: boolean;
  group?: string;
}

/** New from latest: the pipeline it starts over from, and what New pipeline is prefilled with. */
export interface LatestInfo {
  pipelineId: string;
  name: string;
  running: boolean;
  project?: string;
  sampleId: string;
  title: string;
  to: number;
  /** The setup answers the old pipeline was made with. */
  answers: Record<string, string>;
}

/** The badge's tooltip. */
export function updateTitle(u: SampleUpdate): string {
  return u.from === null
    ? `A newer version of the sample ${u.title} is available. Open the pipeline to add it.`
    : `A newer version of the sample ${u.title} is available (version ${u.from} → ${u.to}). Open the pipeline to review it.`;
}

/** The canvas notice's sentence. */
export function noticeText(u: SampleUpdate): string {
  return u.upgrade
    ? `A newer version of the sample ${u.title} is available (version ${u.from} → ${u.to}).`
    : `This pipeline looks like it was made from the sample ${u.title} before Night Shift kept track of sample versions, so it can't be upgraded in place. The sample has changed since.`;
}

/** The label of the set button, when it applies: another pipeline of the same group in the project has an upgrade too. */
export function setLabel(u: SampleUpdate, setIds: string[]): string | null {
  return u.upgrade && u.group && setIds.length ? `Upgrade the whole set (${setIds.length + 1})…` : null;
}

/** Why the notice's buttons are off, or undefined when they work. */
export function noticeBlocked(o: { dirty: boolean; busy: boolean }): string | undefined {
  return o.dirty ? "Save or discard your changes first" : o.busy ? "Working…" : undefined;
}

/** The toast after Upgrade. */
export function upgradedText(n: number, stopped: number, paused = 0): string {
  const what = n === 1 ? "Upgraded to the latest version of the sample." : `Upgraded ${n} pipelines to the latest version of their samples.`;
  const held = paused ? ` ${paused === 1 ? (n === 1 ? "It's" : "One is") : `${paused} are`} paused until marked reviewed; Mark reviewed resumes ${paused === 1 ? "it" : "them"}.` : "";
  return `${what} ${n === 1 ? "It's" : "They're"} marked Not reviewed; Versions… can roll ${n === 1 ? "it" : "them"} back.${held}${stopped ? ` ${stopped === 1 ? "It has" : "They have"} problems to fix, so ${stopped === 1 ? "it was" : "they were"} stopped.` : ""}`;
}

/** A line of a diff, as the dialog shows it. */
export type DiffLine = { op: " " | "-" | "+"; line: string };

/** The diff without the long unchanged stretches: three lines of context round each change. */
export function trimDiff(lines: DiffLine[], context = 3): (DiffLine | { skipped: number })[] {
  const near = lines.map((l, i) => l.op !== " " || lines.slice(Math.max(0, i - context), i + context + 1).some((x) => x.op !== " "));
  const out: (DiffLine | { skipped: number })[] = [];
  let gap = 0;
  lines.forEach((l, i) => {
    if (near[i]) {
      if (gap) out.push({ skipped: gap });
      gap = 0;
      out.push(l);
    } else gap++;
  });
  if (gap) out.push({ skipped: gap });
  return out;
}

/** The next choice without a pick after `at`, going round; `at` itself when all are decided. */
export function nextOpen(choices: { id: string }[], picks: Record<string, unknown>, at: number): number {
  for (let k = 1; k <= choices.length; k++) {
    const i = (at + k) % choices.length;
    if (!picks[choices[i]!.id]) return i;
  }
  return at;
}
