import { scrub } from "./secrets-shape.js";

/** Where /report files issues. Fixed: not configurable. */
export const REPORT_REPO = "ianlee74/night-shift";
/** The branch screenshots are committed to (GitHub has no API for attaching files to an issue). */
export const REPORT_BRANCH = "report-screenshots";
/** The only labels /report may ever apply (never ai-ready, triaged, blocked, needs-triage). */
export const ALLOWED_LABELS = ["from-app", "bug", "enhancement"] as const;
/** The longest new-issue URL the fallback opens. */
export const MAX_URL = 7_500;
export const CUT_NOTE = "…(cut; paste the rest)";

export type ReportKind = "bug" | "feature" | "question";

export interface ReportDraft {
  kind: ReportKind;
  title: string;
  summary: string;
  steps?: string;
  expected?: string;
  actual?: string;
  why?: string;
  extra?: string;
  includeShot: boolean;
}

export interface ReportContext {
  version?: string;
  os?: string;
  page?: string;
  /** Whether a pipeline or item was open (never which). */
  open?: string;
}

const has = (s: string | undefined) => !!s && s.trim().length > 0;

/** The fields still needed before a report can be filed. */
export function reportMissing(d: ReportDraft): string[] {
  const m: string[] = [];
  if (!has(d.title)) m.push("title");
  if (!has(d.summary)) m.push("summary");
  if (d.kind === "bug") {
    if (!has(d.steps) && !(has(d.expected) && has(d.actual))) m.push("steps to reproduce, or what you expected and what happened");
  } else if (d.kind === "feature") {
    if (!has(d.why)) m.push("why");
  }
  return m;
}

export const reportReady = (d: ReportDraft): boolean => reportMissing(d).length === 0;

/** The markdown body that is posted, scrubbed of anything shaped like a secret. */
export function reportBody(d: ReportDraft, ctx?: ReportContext, shotUrl?: string): string {
  const out: string[] = [];
  const sec = (h: string, t: string | undefined) => {
    if (has(t)) out.push(`### ${h}\n${t!.trim()}`);
  };
  if (d.kind === "bug") {
    sec("What happened", [d.summary, d.actual].filter(has).join("\n\n"));
    sec("Steps to reproduce", d.steps);
    sec("Expected", d.expected);
  } else if (d.kind === "feature") {
    sec("What I'd like", d.summary);
    sec("Why", d.why);
  } else sec("Question", d.summary);
  sec("More", d.extra);
  if (shotUrl) out.push(`### Screenshot\n![Screenshot](${shotUrl})`);
  if (ctx) {
    const lines = [ctx.version ? `- Night Shift: ${ctx.version}` : "", ctx.os ? `- OS: ${ctx.os}` : "", ctx.page ? `- Page: ${ctx.page}` : "", ctx.open ? `- ${ctx.open}` : ""].filter(Boolean);
    if (lines.length) out.push(`### Details\n${lines.join("\n")}`);
  }
  out.push("_Filed from the Night Shift app with /report._");
  return scrub(out.join("\n\n"));
}

export const isForbiddenLabel = (name: string): boolean => !(ALLOWED_LABELS as readonly string[]).includes(name);

/** The labels to set: allowed ones that exist in the repo. */
export function reportLabels(kind: ReportKind, repoLabels: string[]): string[] {
  const want = ["from-app", kind === "bug" ? "bug" : kind === "feature" ? "enhancement" : ""].filter(Boolean);
  return want.filter((l) => !isForbiddenLabel(l) && repoLabels.includes(l));
}

/** The issue type (Bug or Feature), if the repo offers it. */
export function reportType(kind: ReportKind, repoTypes: string[]): string | undefined {
  const t = kind === "bug" ? "Bug" : kind === "feature" ? "Feature" : "";
  return t && repoTypes.includes(t) ? t : undefined;
}

/** A pre-filled "new issue" link, cut to MAX_URL. */
export function newIssueUrl(title: string, body: string, labels: string[]): string {
  const base = `https://github.com/${REPORT_REPO}/issues/new`;
  const q = (b: string) => `${base}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(b)}${labels.length ? `&labels=${encodeURIComponent(labels.filter((l) => !isForbiddenLabel(l)).join(","))}` : ""}`;
  let url = q(body);
  if (url.length <= MAX_URL) return url;
  let lo = 0;
  let hi = body.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (q(body.slice(0, mid) + CUT_NOTE).length <= MAX_URL) lo = mid;
    else hi = mid - 1;
  }
  url = q(body.slice(0, lo) + CUT_NOTE);
  return url;
}

/** A screenshot's file name: nothing that could name a path. */
export const validShot = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9_-]+\.png$/.test(s);
