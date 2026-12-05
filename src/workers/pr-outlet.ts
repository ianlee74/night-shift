import { defineWorker } from "../sdk/index.js";
import type { GitHubPrResult } from "./github-common.js";

/**
 * PR outlet: opens the pull request for a pushed branch (or finds the one already open from it).
 * With `approval`, the owner approves opening it first. A PR that needed maintenance already
 * exists, so there is nothing to open.
 */
export default defineWorker({
  kind: "worker",
  name: "pr-outlet",
  title: "Pull request outlet",
  role: "outlet",
  description: "Opens the pull request for a branch a code builder pushed.",
  configSchema: (z) =>
    z.object({
      connector: z
        .string()
        .optional()
        .describe("Which connector to open the pull request through. Empty: the GitHub connector the builder pushed the branch with.")
        .meta({ title: "GitHub connector" }),
      approval: z
        .boolean()
        .default(false)
        .describe("Ask you before opening each pull request. Off: it opens as soon as the branch is pushed.")
        .meta({ title: "Ask me first" }),
      draft: z
        .boolean()
        .default(false)
        .describe("Open pull requests as drafts, which GitHub won't merge until someone marks them ready. Off: they open ready for review.")
        .meta({ title: "Open as a draft" }),
    }),
  presets: [{ name: "open-pr", title: "Open the pull request", config: {}, accepts: [{ type: "github-pr" }] }],
  async deliver(work, ctx) {
    const c = ctx.worker.config as { connector?: string; approval: boolean; draft: boolean };
    const d = work.result?.data as GitHubPrResult | undefined;
    if (!d?.branch) throw new Error("The result has no branch to open a pull request from");
    if (d.pr) return { kind: "done", outcome: `pushed ${d.branch} to ${d.pr}` };
    if (ctx.dryRun) return { kind: "done", outcome: `dry run: would open a PR from ${d.branch}` };
    const connector = c.connector || d.connector || work.origin.connector;
    const input = { repo: d.repo, head: d.branch, base: d.base, title: d.title, body: d.body, draft: c.draft };

    if (c.approval) {
      const a = ctx.answers.at(-1);
      if (!a) {
        return {
          kind: "needs_you",
          question: `Open a pull request for "${d.title}"?`,
          actions: [{ connector, tool: "create_pr", input, summary: `Open a PR from ${d.branch} into ${d.base} in ${d.repo}`, link: { role: "pr", undo: { tool: "close_pr", input: { comment: "Cancelled in Night Shift." }, summary: `Close the PR from ${d.branch}` } } }],
        };
      }
      if (a.approved === false) return { kind: "done", outcome: `not opened: ${a.text ?? "the owner said no"}` };
      const r = (a.results?.[0] ?? {}) as { ref?: string; url?: string };
      if (r.ref) ctx.state.set("pr", r.ref);
      return { kind: "done", outcome: `opened ${r.url ?? r.ref ?? "the PR"}` };
    }

    const pr = await ctx.once("create_pr", () => ctx.connectors.get(connector).call<{ ref: string; url: string; existing: boolean }>("create_pr", input));
    ctx.state.set("pr", pr.ref);
    if (!pr.existing)
      ctx.created({ connector, ref: pr.ref, url: pr.url, title: d.title, role: "pr", undo: { tool: "close_pr", input: { ref: pr.ref, comment: "Cancelled in Night Shift." }, summary: `Close ${pr.ref}` } });
    return { kind: "done", outcome: `${pr.existing ? "found" : "opened"} ${pr.url}` };
  },
});
