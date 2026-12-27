import type { ReportDraft } from "../../shared/report.js";

/** The report's draft card in a conversation, as the AI's replies and the owner change it. */

/** The report as drafted so far; with `ready` it shows the whole card with File issue. */
export interface ReportEntry {
  id: number;
  kind: "report-draft";
  draft: ReportDraft;
  ready: boolean;
  /** The owner's own edit of the body, posted instead of the one made from the draft. */
  body?: string;
  edited?: boolean;
  /** The app details are left out. */
  noDetails?: boolean;
  /** The GitHub connection picked to post it; without one, the last used. */
  connection?: string;
  filed?: { ref: string; url: string; shot?: string; shotError?: string };
}

interface Any {
  id: number;
  kind: string;
}
const isReport = (x: Any): x is ReportEntry => x.kind === "report-draft";

/** The draft that isn't filed yet, if there is one. */
export const openReport = (xs: readonly Any[]): ReportEntry | undefined => xs.filter(isReport).findLast((x) => !x.filed);

/**
 * The conversation with the AI's new draft in it, in place of the one it was made from (`sent`).
 * What the owner did while the AI was answering stays: a title or body typed over, and what they
 * chose to post with it. A reply never puts back the screenshot or the app details they left out.
 */
export function withReply<E extends Any>(xs: E[], id: number, sent: ReportEntry | undefined, r: { draft: ReportDraft; ready: boolean }): (E | ReportEntry)[] {
  const now = openReport(xs);
  const chosen = now ?? (xs as Any[]).findLast(isReport);
  const retitled = !!now && now.draft.title !== (sent?.draft.title ?? "");
  const next: ReportEntry = {
    id,
    kind: "report-draft",
    draft: { ...r.draft, ...(retitled ? { title: now.draft.title } : {}), includeShot: chosen?.draft.includeShot ?? true },
    ready: r.ready,
    ...(now?.edited ? { body: now.body, edited: true } : {}),
    ...(chosen?.noDetails ? { noDetails: true } : {}),
    ...(chosen?.connection ? { connection: chosen.connection } : {}),
  };
  return [...xs.filter((x) => !isReport(x) || x.filed), next];
}
