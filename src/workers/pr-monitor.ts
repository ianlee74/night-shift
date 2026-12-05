import { defineWorker, type Ctx, type MonitorOutcome, type ProposedAction } from "../sdk/index.js";
import { keepClaim, repoInfo, type GitHubPrResult } from "./github-common.js";

/**
 * PR monitor, ported from Night Shift 1's pull-request job. It watches a pull request's checks,
 * reviews and mergeability:
 * - merged or closed: the work is done;
 * - a conflict, failing checks or a review asking for changes: back to the builder (rework), at
 *   most `maxReworks` times, and never twice for the same commit;
 * - a ticket labelled for manual review waits for the owner to test it;
 * - a review required: the owner approves it (a connector action), unless the PR is the
 *   connector's own, which GitHub doesn't let it approve;
 * - ready to merge: merged when `merge` is "auto", approved by the owner when "approve", left for
 *   a person when "never". What a merge needs (checks, reviews) is the repo's own GitHub setup.
 * A PR that only needed maintenance is done once its problem is gone.
 */

interface Pr {
  ref: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  draft: boolean;
  author: string;
  head: string;
  mergeable: string;
  mergeState: string;
  checks: string | null;
  reviewDecision: string | null;
  url: string;
  title: string;
}

interface State {
  pr?: string;
  reworks?: number;
  /** Heads already sent back, so the same commit isn't reworked twice. */
  reworked?: string[];
  /** What was last put to the owner, by head: "review", "merge", "test". */
  asked?: Record<string, string>;
  answered?: number;
}

export default defineWorker({
  kind: "worker",
  name: "pr-monitor",
  title: "Pull request monitor",
  role: "monitor",
  description: "Watches a pull request's checks, reviews and conflicts; sends it back to the builder when it needs work, and merges it when allowed.",
  configSchema: (z) =>
    z.object({
      connector: z
        .string()
        .optional()
        .describe("Which connector to read the pull request from and merge it through. Empty: the GitHub connector the pull request was made with.")
        .meta({ title: "GitHub connector" }),
      merge: z
        .enum(["auto", "approve", "never"])
        .default("never")
        .describe("What happens when the pull request is ready to merge. The repo's own GitHub rules (required checks and reviews) still decide when that is.")
        .meta({ title: "Merging", options: { never: "Never; a person merges", approve: "Ask me before each merge", auto: "Merge when GitHub allows it" } }),
      maxReworks: z
        .number()
        .int("Use a whole number.")
        .min(0, "Use 0 or more.")
        .max(20, "Use 20 or fewer.")
        .default(3)
        .describe("How many times a pull request is sent back to the builder for a conflict, failing checks or requested changes before you're asked to step in. 0: you're asked every time.")
        .meta({ title: "Rounds of fixes before asking me" }),
      intervalSec: z
        .number()
        .int("Use a whole number of seconds.")
        .min(30, "Check at most every 30 seconds.")
        .max(86_400, "Check at least once a day (86400 seconds).")
        .default(300)
        .describe("How long to wait between looks at the pull request while it waits for checks, reviews or a merge, in seconds. 300 is five minutes.")
        .meta({ title: "Seconds between checks" }),
    }),
  presets: [{ name: "watch-and-merge", title: "Watch, and merge when allowed", config: { merge: "auto" }, accepts: [{ type: "github-pr" }] }],
  async check(work, ctx) {
    const c = ctx.worker.config as { connector?: string; merge: "auto" | "approve" | "never"; maxReworks: number; intervalSec: number };
    const d = work.result?.data as GitHubPrResult | undefined;
    if (!d?.branch) throw new Error("The result has no pull request to watch");
    const connector = c.connector || d.connector || work.origin.connector;
    const gh = ctx.connectors.get(connector);
    const st: State = ctx.state.get<State>("monitor") ?? {};
    const save = () => ctx.state.set("monitor", st);
    const wait: MonitorOutcome = { kind: "wait", nextSec: c.intervalSec };

    // The owner's latest answer, seen once.
    const answer = ctx.answers.at(-1);
    const fresh = answer && answer.id !== st.answered ? answer : undefined;
    if (fresh) ((st.answered = fresh.id), save());

    if (!st.pr) {
      st.pr = d.pr ?? (await gh.call<{ ref: string } | null>("find_pr", { repo: d.repo, branch: d.branch }))?.ref;
      if (!st.pr) {
        if (ctx.dryRun) return { kind: "done", outcome: "dry run: no pull request to watch" };
        if (fresh?.choice === "It's finished") return { kind: "done", outcome: "finished (the owner said so)" };
        return { kind: "needs_you", question: `There's no open pull request from ${d.branch} in ${d.repo}. Was it closed or merged by hand?`, choices: ["It's finished", "Check again"] };
      }
      save();
    }
    await keepClaim(ctx, connector, work.origin.ref);

    const pr = await gh.call<Pr>("get_pr", { ref: st.pr });
    if (pr.state === "MERGED") return { kind: "done", outcome: `merged ${pr.url}` };
    if (pr.state === "CLOSED") return { kind: "done", outcome: `closed without merging: ${pr.url}` };

    const rework = (reason: string): MonitorOutcome => {
      if ((st.reworked ?? []).includes(pr.head)) return wait;
      if ((st.reworks ?? 0) >= c.maxReworks) {
        return { kind: "needs_you", question: `${pr.ref} still needs work after ${st.reworks} rounds: ${reason}. Fix it by hand, or answer to send it back once more.` };
      }
      st.reworks = (st.reworks ?? 0) + 1;
      st.reworked = [...(st.reworked ?? []), pr.head];
      save();
      return { kind: "rework", reason };
    };
    // An answer to "still needs work" grants one more round.
    if (fresh && !fresh.results && fresh.approved !== false && (st.reworks ?? 0) >= c.maxReworks && (fresh.text || fresh.choice)) {
      st.reworks = c.maxReworks - 1;
      st.reworked = [];
      save();
    }

    if (pr.mergeable === "CONFLICTING") return rework(`${pr.ref} conflicts with its base branch. Merge the base in and resolve the conflicts.`);
    if (pr.checks === "FAILURE" || pr.checks === "ERROR") return rework(`Checks fail on ${pr.ref} (${pr.checks}). Find out why and fix it.`);
    if (pr.reviewDecision === "CHANGES_REQUESTED") {
      const reviews = await gh.call<{ user: string; state: string; body: string }[]>("pr_reviews", { ref: pr.ref });
      const asks = reviews
        .filter((r) => r.state === "CHANGES_REQUESTED" && r.body.trim())
        .map((r) => `${r.user}: ${r.body.trim()}`)
        .slice(-3);
      return rework(`A review on ${pr.ref} asks for changes.${asks.length ? `\n\n${asks.join("\n\n")}` : ""}`);
    }
    if (d.maintenance && pr.checks !== "PENDING" && pr.checks !== "EXPECTED" && pr.mergeable !== "UNKNOWN" && c.merge === "never") {
      return { kind: "done", outcome: `fixed ${pr.url}` };
    }
    if (pr.checks === "PENDING" || pr.checks === "EXPECTED" || pr.mergeable === "UNKNOWN" || pr.draft) return wait;

    const ask = (what: string, question: string, actions?: ProposedAction[]): MonitorOutcome | null => {
      const asked = st.asked?.[pr.head];
      if (asked === what) {
        // Already asked for this commit: an approval runs its action; anything else waits for a person.
        if (fresh?.approved === false) return wait;
        return null;
      }
      st.asked = { ...st.asked, [pr.head]: what };
      save();
      return { kind: "needs_you", question, ...(actions ? { actions } : {}) };
    };

    // A ticket marked for manual review waits for the owner's test before it merges.
    if (d.ticket) {
      const info = await repoInfo(ctx, connector, d.repo);
      const label = info.labels.manual_review;
      if (label) {
        const t = await gh.call<{ labels: string[]; state: string }>("get_issue", { ref: d.ticket }).catch(() => null);
        if (t?.state === "open" && t.labels.includes(label)) {
          const out = ask("test", `Test ${pr.ref} ("${pr.title}") before it merges. Approve when it works.`, [
            { connector, tool: "remove_label", input: { ref: d.ticket, label }, summary: `Mark ${d.ticket} as tested (remove "${label}")` },
          ]);
          if (out) return out;
          return wait;
        }
      }
    }

    if (pr.reviewDecision === "REVIEW_REQUIRED") {
      const me = await gh
        .call<{ login: string }>("viewer")
        .then((v) => v.login)
        .catch(() => "");
      const out =
        pr.author === me
          ? ask("review", `${pr.ref} ("${pr.title}") needs a review from someone else with write access before it can merge.`, undefined)
          : ask("review", `Approve ${pr.ref} ("${pr.title}")?`, [{ connector, tool: "approve_pr", input: { ref: pr.ref }, summary: `Approve ${pr.ref}`, link: { role: "pr" } }]);
      return out ?? wait;
    }

    const clean = pr.mergeable === "MERGEABLE" && (pr.mergeState === "CLEAN" || pr.mergeState === "HAS_HOOKS");
    if (!clean) return wait;
    if (d.maintenance && c.merge === "never") return { kind: "done", outcome: `fixed ${pr.url}` };
    if (c.merge === "auto") return merged(ctx, connector, pr);
    if (c.merge === "approve") {
      if (fresh?.approved && fresh.results && st.asked?.[pr.head] === "merge") return { kind: "done", outcome: `merged ${pr.url}` };
      return ask("merge", `Merge ${pr.ref} ("${pr.title}")?`, [{ connector, tool: "merge_pr", input: { ref: pr.ref, sha: pr.head }, summary: `Merge ${pr.ref}`, link: { role: "pr" } }]) ?? wait;
    }
    return wait;
  },
});

async function merged(ctx: Ctx, connector: string, pr: Pr): Promise<MonitorOutcome> {
  if (ctx.dryRun) return { kind: "wait" };
  const r = await ctx.once(`merge:${pr.head}`, () => ctx.connectors.get(connector).call<{ merged: boolean; closed: string[] }>("merge_pr", { ref: pr.ref, sha: pr.head }));
  return { kind: "done", outcome: `merged ${pr.url}${r.closed?.length ? `; closed ${r.closed.join(", ")}` : ""}` };
}
