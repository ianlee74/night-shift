import { describe, expect, it } from "vitest";
import { SAMPLES } from "../src/core/samples.js";
import { allAnswered, answersFor, autofill, joinAnswers, planPages, questionKey, setOwn, setShared, splitAnswers, usersOf, type AutofillContext, type CartAnswers } from "../src/renderer/pages/pipeline/sample-cart.js";
import type { SampleInput } from "../src/shared/samples.js";
import type { Workspace } from "../src/shared/workspace.js";

/** New pipeline → Set up (#274): the cart's questions are asked once, and samples with nothing new share a page. */

const conn: SampleInput = { id: "github", kind: "connection", label: "GitHub connection", help: "", codeHost: true };
const repo: SampleInput = { id: "repo", kind: "repo", label: "Repo", help: "", connection: "github" };
const label: SampleInput = { id: "label", kind: "text", label: "Label that starts it", help: "", default: "bug" };
const sample = (id: string, inputs: SampleInput[]) => ({ id, inputs });

describe("the cart's questions", () => {
  it("asks a question once for every sample that asks it, whatever its id", () => {
    const a = sample("a", [conn, repo, label]);
    const b = sample("b", [{ ...conn, id: "gh" }, { ...repo, id: "r", connection: "gh" }]);
    expect(questionKey(a, repo)).toBe(questionKey(b, b.inputs[1]!));
    expect(planPages([a, b])).toEqual([{ samples: ["a", "b"], keys: [questionKey(a, conn), questionKey(a, repo)] }]);
    expect(usersOf([a, b])[questionKey(a, repo)]).toEqual(["a", "b"]);
  });

  it("doesn't ask what has a default", () => {
    const a = sample("a", [label]);
    expect(planPages([a])).toEqual([{ samples: ["a"], keys: [] }]);
    expect(answersFor(a, { shared: {}, own: {} })).toEqual({ label: "bug" });
    expect(allAnswered(a, { shared: {}, own: {} })).toBe(true);
  });

  it("gives a sample with a new question its own page, asking only what's new", () => {
    const a = sample("a", [conn, repo]);
    const c = sample("c", [conn, repo, { id: "chan", kind: "text", label: "Channel", help: "" }]);
    const pages = planPages([a, c]);
    expect(pages.map((p) => p.samples)).toEqual([["a"], ["c"]]);
    expect(pages[1]!.keys).toEqual([questionKey(c, c.inputs[2]!)]);
  });

  it("a repo of another connection is another question", () => {
    const ado: SampleInput = { id: "ado", kind: "connection", label: "Azure DevOps connection", help: "", types: ["azure-devops"] };
    const a = sample("a", [conn, repo]);
    const b = sample("b", [ado, { ...repo, connection: "ado" }]);
    expect(questionKey(a, repo)).not.toBe(questionKey(b, b.inputs[1]!));
  });

  it("an answer given to one sample alone wins over the shared one", () => {
    const a = sample("a", [conn, repo]);
    const b = sample("b", [conn, repo]);
    const ans: CartAnswers = { shared: { [questionKey(a, conn)]: "gh", [questionKey(a, repo)]: "org/web" }, own: { b: { repo: "org/api" } } };
    expect(answersFor(a, ans)).toEqual({ github: "gh", repo: "org/web" });
    expect(answersFor(b, ans)).toEqual({ github: "gh", repo: "org/api" });
  });

  it("the SDLC samples share one page, and SDLC 5's own questions get a second", () => {
    const sdlc = SAMPLES.filter((s) => s.group === "sdlc");
    expect(sdlc).toHaveLength(7);
    const pages = planPages(sdlc);
    expect(pages).toHaveLength(2);
    expect(pages[0]!.samples).toHaveLength(6);
    expect(pages[1]!.samples).toEqual(["sdlc-release"]);
  });
});

/** #344: Set up fills in connections, repos and checkouts from the project, never over the user's answers. */
describe("filling in answers from the project", () => {
  const checkout: SampleInput = { id: "dir", kind: "checkout", label: "Local checkout", help: "", repo: "repo" };
  const one = sample("one", [conn, repo, checkout]);
  const two = sample("two", [conn, repo, checkout]);
  const none: CartAnswers = { shared: {}, own: {} };
  const [connKey, repoKey, dirKey] = one.inputs.map((i) => questionKey(one, i)) as [string, string, string];

  /** A boundary with these repos: [connection, repo, path?]. */
  const workspace = (...repos: [string, string, string?][]): Workspace => ({
    repos: repos.map(([connector, r, path]) => ({ connector, repo: r, access: "pr", ...(path ? { path } : {}) })),
    folders: [],
    connectors: [],
    providers: [],
    worktrees: { where: "data" },
    env: {},
    shell: [],
  });
  const ctx = (o: Partial<AutofillContext> & { fits?: string[] } = {}): AutofillContext => ({ project: "p", connections: () => o.fits ?? ["gh"], checkout: () => undefined, ...o });
  /** Fills in, and checks that doing it again changes nothing (or the wizard's effect would never settle). */
  const fill = (cart: Parameters<typeof autofill>[0], a: CartAnswers, c: AutofillContext) => {
    const out = autofill(cart, a, c);
    expect(autofill(cart, out, c)).toBe(out);
    return out;
  };
  const got = (a: CartAnswers, s = one) => answersFor(s, a);
  const web = workspace(["gh", "org/web", "/web"]);

  it("fills in the project's one repo, and its checkout from the project, else from what is known", () => {
    expect(got(fill([one], none, ctx({ workspace: web })))).toEqual({ github: "gh", repo: "org/web", dir: "/web" });
    const known = ctx({ workspace: workspace(["gh", "org/web"]), checkout: (r) => (r === "org/web" ? "/known" : undefined) });
    expect(got(fill([one], none, known))).toEqual({ github: "gh", repo: "org/web", dir: "/known" });
  });

  it("leaves the repo empty when the project has none, or several on the connection", () => {
    for (const w of [workspace(), workspace(["gh", "org/web"], ["gh", "org/api"])]) expect(got(fill([one], none, ctx({ workspace: w })))).toEqual({ github: "gh", repo: "", dir: "" });
  });

  it("counts only the repos on the chosen connection", () => {
    expect(got(fill([one], none, ctx({ workspace: workspace(["gh", "org/web"], ["other", "org/api"]) }))).repo).toBe("org/web");
    expect(got(fill([one], none, ctx({ workspace: workspace(["other", "org/api"]) })))).toEqual({ github: "gh", repo: "", dir: "" });
  });

  it("fills in the repo when the project arrives later", () => {
    const before = fill([one], none, ctx());
    expect(got(before)).toEqual({ github: "gh", repo: "", dir: "" });
    expect(got(fill([one], before, ctx({ workspace: web }))).repo).toBe("org/web");
  });

  it("picks the only repo's connection when several fit", () => {
    const fits = ["gh", "gh2"];
    const on2 = workspace(["gh2", "org/web"]);
    expect(got(fill([one], none, ctx({ fits, workspace: on2 })))).toMatchObject({ github: "gh2", repo: "org/web" });
    expect(got(fill([one], none, ctx({ fits: ["gh", "gh3"], workspace: on2 })))).toMatchObject({ github: "", repo: "" });
    expect(got(fill([one], none, ctx({ fits, workspace: workspace(["gh", "org/web"], ["gh2", "org/api"]) })))).toMatchObject({ github: "", repo: "" });
    // The same repo on both: the user picks the connection, and the repo follows.
    const both = ctx({ fits, workspace: workspace(["gh", "org/web"], ["gh2", "org/web"]) });
    const open = fill([one], none, both);
    expect(got(open).github).toBe("");
    expect(got(fill([one], setShared(open, connKey, "gh2"), both)).repo).toBe("org/web");
  });

  it("follows the connection the user picks, and ignores repos on one that doesn't fit", () => {
    const c = ctx({ fits: ["gh", "gh2"], workspace: web });
    const first = fill([one], none, c);
    expect(got(fill([one], setShared(first, connKey, "gh2"), c))).toEqual({ github: "gh2", repo: "", dir: "" });
    const off: CartAnswers = { shared: { [connKey]: "gh" }, own: {} };
    expect(got(fill([one], off, ctx({ fits: ["gh2"], workspace: web }))).repo).toBe("");
  });

  it("Ask the bot: fills in App A and leaves the other app to the user", () => {
    const bot = SAMPLES.find((s) => s.id === "ask-the-bot")!;
    const c = ctx({ workspace: web, connections: (i) => (i.types?.includes("github") ? ["gh"] : ["sl"]) });
    expect(got(fill([bot], none, c), bot)).toMatchObject({ slack: "sl", github: "gh", app_a: "org/web", app_a_checkout: "/web", app_b: "" });
  });

  it("keeps answers carried over by New from latest", () => {
    const seeded: CartAnswers = { shared: { [connKey]: "gh", [repoKey]: "org/old", [dirKey]: "/old" }, own: {} };
    expect(got(fill([one], seeded, ctx({ workspace: web })))).toEqual({ github: "gh", repo: "org/old", dir: "/old" });
  });

  it("keeps a cleared or replaced repo, and a filled-in checkout follows it", () => {
    const c = ctx({ workspace: web, checkout: (r) => (r === "org/api" ? "/api" : undefined) });
    const first = fill([one], none, c);
    const cleared = fill([one], setShared(first, repoKey, ""), c);
    expect(got(cleared)).toEqual({ github: "gh", repo: "", dir: "" });
    expect(got(fill([one], setShared(cleared, "text|other||", "x"), c)).repo).toBe("");
    expect(got(fill([one], setShared(first, repoKey, "org/api"), c))).toMatchObject({ repo: "org/api", dir: "/api" });
    expect(got(fill([one], setShared(first, repoKey, "org/unknown"), c))).toMatchObject({ repo: "org/unknown", dir: "" });
    // A checkout the user typed stays.
    const typed = setShared(first, dirKey, "/mine");
    expect(got(fill([one], setShared(typed, repoKey, "org/api"), c)).dir).toBe("/mine");
    // Picking the same value again makes it the user's too.
    expect(got(fill([one], setShared(first, repoKey, "org/web"), ctx({ project: "q" }))).repo).toBe("org/web");
  });

  it("works it out again for another project, keeping what the user typed", () => {
    const fits = ["gh", "gh2"];
    const a = ctx({ fits, workspace: web });
    const b = ctx({ fits, project: "q", workspace: workspace(["gh2", "org/api", "/api"]) });
    const first = fill([one], none, a);
    expect(got(first)).toEqual({ github: "gh", repo: "org/web", dir: "/web" });
    expect(got(fill([one], first, b))).toEqual({ github: "gh2", repo: "org/api", dir: "/api" });
    expect(got(fill([one], first, ctx({ fits, project: "" })))).toEqual({ github: "", repo: "", dir: "" });
    expect(got(fill([one], setShared(first, repoKey, "org/mine"), b)).repo).toBe("org/mine");
    const cleared = fill([one], setShared(first, repoKey, ""), a);
    expect(got(fill([one], cleared, b))).toEqual({ github: "gh2", repo: "org/api", dir: "/api" });
  });

  it("splits with who gave each answer, and joins back to the shared ones", () => {
    const cart = [one, two];
    const keys = [connKey, repoKey, dirKey];
    const c = ctx({ workspace: web });
    const first = fill(cart, none, c);
    const apart = fill(cart, splitAnswers(first, cart, keys), c);
    expect(apart.own.one).toEqual({ github: "gh", repo: "org/web", dir: "/web" });
    // Still filled in, so another project replaces both.
    const moved = fill(cart, apart, ctx({ project: "q", workspace: workspace(["gh", "org/api"]) }));
    expect([got(moved, one).repo, got(moved, two).repo]).toEqual(["org/api", "org/api"]);
    // Changing one leaves the other.
    const changed = fill(cart, setOwn(apart, "two", "repo", "org/mine"), c);
    expect(got(changed, one)).toMatchObject({ repo: "org/web", dir: "/web" });
    expect(got(changed, two)).toMatchObject({ repo: "org/mine", dir: "" });
    const joined = fill(cart, joinAnswers(changed, cart, keys), c);
    expect(joined).toEqual({ ...first, own: { one: {}, two: {} }, edited: {} });
    // A cleared repo stays cleared on both sides of a split.
    const cleared = fill(cart, setShared(first, repoKey, ""), c);
    expect(got(fill(cart, splitAnswers(cleared, cart, keys), c), two).repo).toBe("");
  });

  it("a split keeps what a sample has of its own, and a join its answers to other questions", () => {
    const a: CartAnswers = { shared: { [repoKey]: "org/web" }, own: { one: { repo: "org/own", label: "x" } } };
    const apart = splitAnswers(a, [one, two], [repoKey]);
    expect(apart.own).toEqual({ one: { repo: "org/own", label: "x" }, two: { repo: "org/web" } });
    expect(joinAnswers(apart, [one, two], [repoKey]).own).toEqual({ one: { label: "x" }, two: {} });
  });

  it("fills in a shared repo only when the samples agree on it", () => {
    const own = { one: { github: "gh" }, two: { github: "gh2" } };
    const fits = ["gh", "gh2"];
    const apart = fill([one, two], { shared: {}, own }, ctx({ fits, workspace: workspace(["gh", "org/web"], ["gh2", "org/api"]) }));
    expect(got(apart).repo).toBe("");
    const agree = fill([one, two], { shared: {}, own }, ctx({ fits, workspace: workspace(["gh", "org/web"], ["gh2", "org/web"]) }));
    expect(got(agree).repo).toBe("org/web");
  });

  it("compares repo names without regard to case", () => {
    const c = ctx({ workspace: workspace(["gh", "Org/Web"], ["gh", "org/web", "/web"]) });
    expect(got(fill([one], none, c))).toEqual({ github: "gh", repo: "Org/Web", dir: "/web" });
  });
});
