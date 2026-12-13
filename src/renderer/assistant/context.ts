/**
 * Which existing pipelines an Assistant conversation has been about, so a follow-up question (asked
 * from another page) and the designer started from it still get those pipelines in full.
 */

/** What this reads from a conversation's entries: the answers and what each was sent with. */
export interface DiscussedEntry {
  kind: string;
  answer?: {
    attached?: { cmd: string; args?: unknown }[];
    editing?: { pipeline: string };
    item?: { pipeline: string };
  };
}

/** Read commands whose `id` names a pipeline. */
const BY_ID = new Set(["pipeline.show", "pipeline.live", "pipeline.analysis-data", "pipeline.version"]);
/** Read commands whose `pipeline` names one. */
const BY_PIPELINE = new Set(["work.list", "runs.list"]);

/** The pipelines a conversation's answers were about, newest first, each once. */
export function discussedPipelines(entries: readonly DiscussedEntry[]): string[] {
  const out: string[] = [];
  const add = (id: unknown) => {
    if (typeof id === "string" && id && !out.includes(id)) out.push(id);
  };
  for (let i = entries.length - 1; i >= 0; i--) {
    const a = entries[i]!.kind === "ai" ? entries[i]!.answer : undefined;
    if (!a) continue;
    add(a.editing?.pipeline);
    add(a.item?.pipeline);
    for (const x of a.attached ?? []) {
      const args = (x.args ?? {}) as { id?: unknown; pipeline?: unknown };
      if (BY_ID.has(x.cmd)) add(args.id);
      else if (BY_PIPELINE.has(x.cmd)) add(args.pipeline);
    }
  }
  return out;
}

/** The pipelines named in some text, by id or by name (whole words, case ignored), in the order given. */
export function mentionedPipelines(text: string, list: readonly { id: string; name: string }[]): string[] {
  const t = text.toLowerCase();
  const has = (word: string) => {
    const w = word.trim().toLowerCase();
    if (w.length < 4) return false;
    let at = t.indexOf(w);
    while (at >= 0) {
      const before = at === 0 ? "" : t[at - 1]!;
      const after = t[at + w.length] ?? "";
      if (!/[\p{L}\p{N}_-]/u.test(before) && !/[\p{L}\p{N}_-]/u.test(after)) return true;
      at = t.indexOf(w, at + 1);
    }
    return false;
  };
  return list.filter((p) => has(p.id) || has(p.name)).map((p) => p.id);
}
