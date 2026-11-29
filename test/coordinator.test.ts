import { describe, expect, it } from "vitest";
import { claimsOn, findAnswer, liveClaim, releaseClaim, renewClaim, tryClaim } from "../src/coordinator.js";
import { formatMarker } from "../src/markers.js";
import { FakeGitHub } from "./fakes.js";

const R = "o/game";
const claimText = (run: string, instance: string, job = "implement") => `${formatMarker("claim", { job, run, instance })}\nImplementing.`;

describe("claims", () => {
  it("wins an uncontested claim", async () => {
    const f = new FakeGitHub();
    f.addIssue(R, 1);
    const c = await tryClaim(f.asGitHub(), R, 1, "implement", "run-a", "bot@pc");
    expect(c?.commentId).toBeGreaterThan(0);
    expect(liveClaim(await claimsOn(f.asGitHub(), R, 1), "implement")?.run).toBe("run-a");
  });

  it("loses to an earlier live claim and releases its own", async () => {
    const f = new FakeGitHub();
    f.perms.set("alice", "write");
    f.addIssue(R, 1);
    f.comment(R, 1, claimText("run-x", "alice@desk"), "alice", new Date(Date.now() - 60_000));
    const c = await tryClaim(f.asGitHub(), R, 1, "implement", "run-a", "bot@pc");
    expect(c).toBeNull();
    const mine = f.comments.get(`${R}#1`)!.at(-1)!;
    expect(mine.body.trimEnd().endsWith("Released.")).toBe(true);
  });

  it("ignores claims from people without write access", async () => {
    const f = new FakeGitHub();
    f.perms.set("mallory", "read");
    f.addIssue(R, 1);
    f.comment(R, 1, claimText("run-x", "mallory@pc"), "mallory", new Date(Date.now() - 60_000));
    const c = await tryClaim(f.asGitHub(), R, 1, "implement", "run-a", "bot@pc");
    expect(c).not.toBeNull();
  });

  it("counts liveness from the last edit, so renewal keeps a claim alive", async () => {
    const f = new FakeGitHub();
    f.addIssue(R, 1);
    const c = (await tryClaim(f.asGitHub(), R, 1, "implement", "run-a", "bot@pc"))!;
    const posted = f.comments.get(`${R}#1`)![0]!;
    posted.created_at = posted.updated_at = new Date(Date.now() - 3 * 3600_000).toISOString();
    expect(liveClaim(await claimsOn(f.asGitHub(), R, 1), "implement")).toBeUndefined();
    await renewClaim(f.asGitHub(), c);
    expect(liveClaim(await claimsOn(f.asGitHub(), R, 1), "implement")?.run).toBe("run-a");
    await releaseClaim(f.asGitHub(), c, "Done.");
    expect(liveClaim(await claimsOn(f.asGitHub(), R, 1), "implement")).toBeUndefined();
  });

  it("merge claims expire after 15 minutes", async () => {
    const f = new FakeGitHub();
    f.addIssue(R, 1);
    f.comment(R, 1, claimText("m1", "bot@pc", "merge"), "bot", new Date(Date.now() - 16 * 60_000));
    expect(liveClaim(await claimsOn(f.asGitHub(), R, 1), "merge")).toBeUndefined();
  });
});

describe("findAnswer", () => {
  it("finds the first unmarked write-access comment after the latest question", async () => {
    const f = new FakeGitHub();
    f.perms.set("owner", "admin");
    f.perms.set("player", "read");
    f.addIssue(R, 5);
    const t0 = Date.now() - 10_000;
    f.comment(R, 5, `${formatMarker("question", { run: "r1" })}\nWhich colour?`, "bot", new Date(t0));
    f.comment(R, 5, "Red please", "player", new Date(t0 + 1000));
    expect(await findAnswer(f.asGitHub(), R, 5)).toBeNull();
    const ans = f.comment(R, 5, "Blue.", "owner", new Date(t0 + 2000));
    expect(await findAnswer(f.asGitHub(), R, 5)).toEqual({ url: `https://github.com/${R}/issues/5#issuecomment-${ans.id}`, by: "owner" });
  });
});
