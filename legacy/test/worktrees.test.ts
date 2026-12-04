import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parseProjectConfig } from "../src/projectConfig.js";
import {
  addWorktree,
  appendNotice,
  NOTICES_FILE,
  pullShared,
  removeSession,
  sessionDirFor,
  sessionOf,
  sharedCheckout,
} from "../src/worktrees.js";

/** Real git against temp repos: these functions touch the user's own checkouts. */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

process.env.NIGHTSHIFT_HOME ??= fs.mkdtempSync(path.join(os.tmpdir(), "ap-home-"));
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();

/** A bare origin with one commit on main, and a clone of it on main. */
function repo(name: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `git-${name}-`));
  const origin = path.join(root, `${name}.git`);
  fs.mkdirSync(origin);
  git(origin, "init", "--bare", "--quiet", "--initial-branch=main");
  const seed = path.join(root, "seed");
  execFileSync("git", ["clone", "--quiet", origin, seed]);
  git(seed, "checkout", "--quiet", "-B", "main");
  fs.writeFileSync(path.join(seed, "a.txt"), "1\n");
  git(seed, "add", "a.txt");
  git(seed, "commit", "--quiet", "-m", "one");
  git(seed, "push", "--quiet", "origin", "main");
  const clone = path.join(root, name);
  execFileSync("git", ["clone", "--quiet", origin, clone]);
  const push = (file: string, text: string) => {
    fs.writeFileSync(path.join(seed, file), text);
    git(seed, "add", file);
    git(seed, "commit", "--quiet", "-m", file);
    git(seed, "push", "--quiet", "origin", "main");
    return git(seed, "rev-parse", "HEAD");
  };
  return { root, origin, clone, push };
}

describe("shared checkouts", () => {
  it("defaults other repos to siblings of the primary checkout, named after the repo", () => {
    const parsed = parseProjectConfig(
      "version: 1\nname: T\nrepos:\n  - { repo: o/game, short: game, default: true }\n  - { repo: o/game-content, short: content }\n",
    );
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const primary = path.join(os.tmpdir(), "code", "game");
    expect(sharedCheckout(parsed.config, { checkout: primary }, "o/game")).toBe(primary);
    expect(sharedCheckout(parsed.config, { checkout: primary }, "o/game-content")).toBe(path.join(os.tmpdir(), "code", "game-content"));
    expect(sharedCheckout(parsed.config, { checkout: primary, checkouts: { content: "X:/c" } }, "o/game-content")).toBe("X:/c");
  });

  it("rejects two repos with the same name", () => {
    const parsed = parseProjectConfig("version: 1\nname: T\nrepos:\n  - { repo: a/x, short: a, default: true }\n  - { repo: b/x, short: b }\n");
    expect(parsed.ok).toBe(false);
  });

  it("fast-forwards a clean checkout on its default branch", async () => {
    const r = repo("ff");
    const to = r.push("b.txt", "2\n");
    const res = await pullShared(r.clone, "main");
    expect(res).toMatchObject({ ok: true, moved: true, to });
    expect(git(r.clone, "rev-parse", "HEAD")).toBe(to);
    expect((await pullShared(r.clone, "main")).moved).toBe(false);
  });

  it("leaves a dirty, off-branch or diverged checkout alone", async () => {
    const dirty = repo("dirty");
    dirty.push("b.txt", "2\n");
    fs.writeFileSync(path.join(dirty.clone, "a.txt"), "local edit\n");
    const before = git(dirty.clone, "rev-parse", "HEAD");
    expect(await pullShared(dirty.clone, "main")).toMatchObject({ ok: false, moved: false });
    expect(git(dirty.clone, "rev-parse", "HEAD")).toBe(before);
    expect(fs.readFileSync(path.join(dirty.clone, "a.txt"), "utf8")).toBe("local edit\n");

    const off = repo("off");
    git(off.clone, "checkout", "--quiet", "-b", "feature");
    expect((await pullShared(off.clone, "main")).why).toMatch(/is on feature/);

    const div = repo("div");
    div.push("b.txt", "2\n");
    fs.writeFileSync(path.join(div.clone, "c.txt"), "mine\n");
    git(div.clone, "add", "c.txt");
    git(div.clone, "commit", "--quiet", "-m", "local");
    const mine = git(div.clone, "rev-parse", "HEAD");
    expect((await pullShared(div.clone, "main")).why).toMatch(/can't fast-forward/);
    expect(git(div.clone, "rev-parse", "HEAD")).toBe(mine);
  });
});

describe("session folders", () => {
  let game: ReturnType<typeof repo>;
  let content: ReturnType<typeof repo>;
  beforeAll(() => {
    game = repo("game");
    content = repo("content");
  });

  it("puts each repo's worktree in the session folder and removes them all through their own checkouts", async () => {
    const wt = await addWorktree({ checkout: game.clone, project: "o/game", runId: "implement-1", repo: "o/game", defaultBranch: "main" });
    const session = sessionDirFor("o/game", "implement-1");
    expect(wt.path).toBe(path.join(session, "game"));
    expect(sessionOf(wt.path)).toBe(path.resolve(session));
    // The worker adds a second repo's worktree on a branch of its own.
    git(content.clone, "worktree", "add", "--quiet", "-b", "fix-1", path.join(session, "content"), "origin/main");
    appendNotice(session, "content moved");
    expect(fs.readFileSync(path.join(session, NOTICES_FILE), "utf8")).toContain("content moved");

    const res = await removeSession(session);
    expect(res.removed).toBe(true);
    expect(res.worktrees.map((w) => [path.basename(w.dir), w.branch, w.removed])).toEqual([
      ["content", "fix-1", true],
      ["game", null, true],
    ]);
    expect(path.resolve(res.worktrees[0]!.checkout!).toLowerCase()).toBe(path.resolve(content.clone).toLowerCase());
    expect(fs.existsSync(session)).toBe(false);
    expect(git(content.clone, "worktree", "list")).not.toContain("fix-1");
  });

  it("keeps a worktree with changes, and the session folder with it", async () => {
    const wt = await addWorktree({ checkout: game.clone, project: "o/game", runId: "implement-2", repo: "o/game", defaultBranch: "main" });
    fs.writeFileSync(path.join(wt.path, "a.txt"), "changed\n");
    const res = await removeSession(sessionDirFor("o/game", "implement-2"));
    expect(res.removed).toBe(false);
    expect(res.worktrees[0]!.removed).toBe(false);
    expect(fs.existsSync(path.join(wt.path, "a.txt"))).toBe(true);
  });

  it("never treats a pre-session worktree's parent as a session folder", () => {
    const legacy = path.join(process.env.NIGHTSHIFT_HOME!, "worktrees", "o-game", "implement-0");
    expect(sessionOf(legacy)).toBeNull();
    expect(sessionOf(path.join(process.env.NIGHTSHIFT_HOME!, "worktrees", "_scratch", "r", "x"))).toBeNull();
  });
});
