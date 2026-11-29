import { z } from "zod";

/** The run report every worker ends with (SPEC §5.4). */

export const ReportSchema = z.object({
  nightshift_report: z.literal(1),
  status: z.enum(["done", "question", "blocked", "failed", "needs-review", "parked"]),
  waiting_on: z.string().max(200).optional(),
  ticket: z.string().max(200).optional(),
  prs: z.array(z.string().max(200)).max(20).default([]),
  summary: z.string().max(4000).default(""),
  question: z.string().max(4000).optional(),
  learned: z.string().max(500).optional(),
  /** Implementation runs: true when more slices of the ticket remain to build. */
  more_slices: z.boolean().optional(),
  /** Release-note runs only: the note text. */
  note: z.string().max(2000).optional(),
});

export type RunReport = z.infer<typeof ReportSchema>;

/** Finds the last fenced JSON block with `nightshift_report` in the final message. */
export function parseReport(text: string | null | undefined): RunReport | null {
  if (!text) return null;
  const blocks = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n```/g)].map((m) => m[1]!);
  for (const b of blocks.reverse()) {
    if (!b.includes("nightshift_report")) continue;
    try {
      const r = ReportSchema.safeParse(JSON.parse(b));
      if (r.success) {
        const d = r.data;
        for (const k of ["waiting_on", "question", "learned", "note"] as const) if (d[k] === "") delete d[k];
        return d;
      }
    } catch {}
  }
  return null;
}
