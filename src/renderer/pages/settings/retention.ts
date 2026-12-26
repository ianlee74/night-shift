/** Settings → App → Data retention: what a shorter time deletes, which can't be brought back. */

export interface Days {
  transcriptDays: number;
  logDays: number;
  projectLogDays: number;
}

const WHAT: Record<keyof Days, string> = {
  transcriptDays: "Transcripts of finished work",
  logDays: "Full step and AI logs of finished work",
  projectLogDays: "Project log entries",
};
const kept = (d: number) => (d === 0 ? "kept forever until now" : `kept ${d} day${d === 1 ? "" : "s"} until now`);

/** What saving these days deletes at once, a line each. 0 keeps everything, so going to 0 deletes nothing and leaving it does. */
export function retentionLosses(before: Days, after: Partial<Days>): string[] {
  return (Object.keys(WHAT) as (keyof Days)[]).flatMap((k) => {
    const was = before[k];
    const now = after[k];
    if (now === undefined || now === was || now === 0 || (was !== 0 && now > was)) return [];
    return [`${WHAT[k]} older than ${now} day${now === 1 ? "" : "s"} (${kept(was)}).`];
  });
}

/** A typed number of days, or null when it isn't one. An empty box isn't 0, which would mean "keep forever". */
export function daysOf(text: string): number | null {
  return /^\d{1,5}$/.test(text.trim()) ? Number(text) : null;
}
