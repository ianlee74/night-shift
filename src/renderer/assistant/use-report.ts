import { useMemo, type RefObject } from "react";
import { PAGES, type PageId, type Viewing } from "../lib";
import type { ReportContext, ReportDraft } from "../../shared/report";
import type { Conversation, Entry, Session, SkillList } from "./entries";
import { exec } from "./exec";
import type { Turn } from "./turn";

/** Reporting an issue in the conversation: the screenshot, and the draft the AI keeps up to date. */
export function useReport({
  page, viewing, full, reporting, session, skills, loadSkills, change, addTo, nextId, withAi, waitOn, failed, note, begin,
}: Conversation & {
  page: PageId;
  viewing: Viewing | null;
  full: boolean;
  reporting: boolean;
  session: RefObject<Session>;
  skills: SkillList | null;
  loadSkills(): Promise<SkillList>;
  nextId(s: Session): number;
  withAi<T>(f: (t: Turn<Session>) => Promise<T>): Promise<T | undefined>;
  failed(t: Turn<Session>, e: unknown): void;
  note(text: string): void;
  /** Turns the conversation on screen into a report. */
  begin(shot: { shot?: string; shotNote?: string }): void;
}) {
  /** What the owner is looking at, named in the report's details: the page, and whether a pipeline or item was open (never which). */
  const pageName = PAGES.find((x) => x.id === page)?.label ?? String(page);
  const open = viewing?.pipeline ? "A pipeline was open" : viewing?.work ? "A work item was open" : undefined;
  const reportDetails = useMemo<ReportContext>(() => ({ page: pageName, ...(open ? { open } : {}) }), [pageName, open]);

  /** A screenshot of the page beside the panel, or why there isn't one. */
  const takeShot = async (): Promise<{ shot?: string; shotNote?: string }> => {
    if (full) return { shotNote: "No screenshot: the Assistant is full screen. Dock the Assistant to include a screenshot." };
    const el = document.querySelector("main.main");
    if (!el) return { shotNote: "No screenshot: the page area wasn't found." };
    const r = el.getBoundingClientRect();
    try {
      const c = await exec<{ shot: string }>("desktop.capture", { rect: { x: r.left, y: r.top, width: r.width, height: r.height } });
      return { shot: c.shot };
    } catch (err) {
      return { shotNote: `No screenshot: ${(err as Error).message}` };
    }
  };
  /** Takes the screenshot again (the Take screenshot button) and keeps it on the report marker. */
  const retakeShot = async () => {
    const mine = session.current;
    const got = await takeShot();
    change(mine, (xs) => {
      const i = xs.map((x) => x.kind).lastIndexOf("report");
      return i < 0 ? xs : xs.map((x, j) => (j === i ? ({ ...x, shot: got.shot, shotNote: got.shotNote } as Entry) : x));
    });
  };
  const patchReport = (id: number, patch: Partial<Extract<Entry, { kind: "report-draft" }>>) => change(session.current, (xs) => xs.map((x) => (x.id === id && x.kind === "report-draft" ? { ...x, ...patch } : x)));

  /** Turns the open conversation into an issue report (/report): the screenshot first, before anything changes. */
  const startReport = async (first: string) => {
    if (reporting) return note("This conversation is already an issue report: say what happened.");
    const mine = session.current;
    const got = await takeShot();
    // Another conversation was opened while the screenshot was taken: this isn't its report.
    if (session.current !== mine) return;
    begin(got);
    if (first.trim()) await reportSay(first.trim());
  };

  /** What's typed while reporting: one AI call that updates the draft, whose card shows when it's ready. */
  const reportSay = (msg: string): Promise<void> =>
    withAi(async (t) => {
      const mine = t.session;
      waitOn(t, "The AI is working on your report");
      const list = await loadSkills().catch(() => skills);
      if (list && list.providers === 0) return addTo(mine, { kind: "no-provider" });
      try {
        const old = [...mine.entries].reverse().find((x): x is Extract<Entry, { kind: "report-draft" }> => x.kind === "report-draft" && !x.filed);
        await t.until(Promise.resolve());
        const r = await t.until(
          exec<{ text: string; draft: ReportDraft; ready: boolean }>("assistant.report-draft", {
            text: msg,
            draft: old?.draft,
            history: mine.history.slice(-8),
            context: `The owner is on the ${pageName} page.`,
            turn: t.id,
          }),
        );
        mine.history = [...mine.history, { who: "you", text: msg }, { who: "ai", text: r.text }];
        addTo(mine, { kind: "reporter", text: r.text });
        const includeShot = old?.draft.includeShot ?? true;
        const id = nextId(mine);
        change(mine, (xs) => {
          const keep = old?.edited ? { body: old.body, edited: true } : {};
          return [...xs.filter((x) => x !== old && !(x.kind === "report-draft" && !x.filed)), { id, kind: "report-draft", draft: { ...r.draft, includeShot }, ready: r.ready, ...keep } as Entry];
        });
      } catch (e) {
        failed(t, e);
      }
    });

  return { reportDetails, retakeShot, patchReport, startReport, reportSay };
}
