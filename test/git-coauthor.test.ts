import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { creditCoAuthor, prepareGitWorkspace, pushBranch, type GitWorkspace } from "../src/core/git-workspace.js";

/** Crediting a GitHub App's bot as co-author before a push: real git against temp repos. */

vi.setConfig({ testTimeout: 60_000 });

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const BOT = { name: "night-bot[bot]", email: "41+night-bot[bot]@users.noreply.github.com" };
const TRAILER = `Co-authored-by: ${BOT.name} <${BOT.email}>`;

async function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ns-coauthor-"));
  const origin = path.join(root, "app.git");
  fs.mkdirSync(origin);
  git(origin, "init", "--bare", "--quiet", "--initial-branch=main");
  const clone = path.join(root, "app");
  execFileSync("git", ["clone", "--quiet", origin, clone]);
  for (const [k, v] of [["user.name", "Ian"], ["user.email", "ian@example.com"], ["commit.gpgsign", "false"]]) git(clone, "config", k!, v!);
  git(clone, "checkout", "--quiet", "-B", "main");
  fs.writeFileSync(path.join(clone, "a.txt"), "1\n");
  git(clone, "add", "a.txt");
  git(clone, "commit", "--quiet", "-m", "seed");
  git(clone, "push", "--quiet", "origin", "main");
  const ws = await prepareGitWorkspace({ info: { repo: "o/app", short: "app", default: true, path: clone, defaultBranch: "main" }, root: path.join(root, "ws"), branch: "nightshift/1-x", existing: false });
  const commit = (file: string, msg: string) => {
    fs.writeFileSync(path.join(ws.dir, file), file);
    git(ws.dir, "add", file);
    git(ws.dir, "commit", "--quiet", "-m", msg);
    return git(ws.dir, "rev-parse", "HEAD");
  };
  return { ws, origin, commit };
}

const info = (dir: string, rev: string) => git(dir, "log", "-1", "--format=%an <%ae>|%cn <%ce>|%at|%ct|%T", rev);

describe("crediting the app as co-author", () => {
  it("rewords only unpushed commits, keeping author, committer, dates and files, and pushes without force", async () => {
    const { ws, origin, commit } = await setup();
    const first = commit("b.txt", "First change\n\nWhy it was needed.");
    const firstInfo = info(ws.dir, first);
    commit("c.txt", "Second change");
    const before = git(ws.dir, "rev-parse", "HEAD");
    const beforeInfo = info(ws.dir, before);

    expect(await creditCoAuthor(ws, BOT)).toEqual({ reworded: 2 });
    const head = git(ws.dir, "rev-parse", "HEAD");
    expect(head).not.toBe(before);
    expect(info(ws.dir, head)).toBe(beforeInfo); // same people, dates and tree
    expect(info(ws.dir, "HEAD~1")).toBe(firstInfo);
    expect(git(ws.dir, "log", "-1", "--format=%B", "HEAD~1")).toBe(`First change\n\nWhy it was needed.\n\n${TRAILER}`);
    expect(git(ws.dir, "log", "-1", "--format=%B", "HEAD")).toBe(`Second change\n\n${TRAILER}`);
    expect(git(ws.dir, "log", "-1", "--format=%s", "HEAD~2")).toBe("seed"); // the base is untouched
    expect(git(ws.dir, "status", "--porcelain")).toBe("");
    expect(git(ws.dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe(ws.branch);

    // Again: nothing new to credit.
    expect(await creditCoAuthor(ws, BOT)).toEqual({ reworded: 0 });
    expect(git(ws.dir, "rev-parse", "HEAD")).toBe(head);

    const pushed = await pushBranch(ws);
    expect(pushed).toMatchObject({ head, created: true });
    expect(git(origin, "rev-parse", `refs/heads/${ws.branch}`)).toBe(head);

    // A later commit is credited; the pushed ones keep their ids, so the next push isn't forced.
    commit("d.txt", "Rework");
    expect(await creditCoAuthor({ ...ws, pushed: true } as GitWorkspace, BOT)).toEqual({ reworded: 1 });
    expect(git(ws.dir, "rev-parse", "HEAD~1")).toBe(head);
    expect((await pushBranch(ws)).created).toBe(false);
    expect(git(origin, "log", "-1", "--format=%an|%B", `refs/heads/${ws.branch}`)).toBe(`Ian|Rework\n\n${TRAILER}`);
  });

  it("leaves signed commits and odd co-authors alone", async () => {
    const { ws, commit } = await setup();
    const sha = commit("b.txt", "Signed");
    // A commit object with a signature header, as a signed commit has.
    const raw = git(ws.dir, "cat-file", "commit", sha);
    const cut = raw.indexOf("\n\n");
    const signed = `${raw.slice(0, cut)}\ngpgsig -----BEGIN PGP SIGNATURE-----\n x\n -----END PGP SIGNATURE-----${raw.slice(cut)}\n`;
    const forged = execFileSync("git", ["-C", ws.dir, "hash-object", "-t", "commit", "-w", "--stdin"], { input: signed, encoding: "utf8" }).trim();
    git(ws.dir, "update-ref", "HEAD", forged);
    expect(await creditCoAuthor(ws, BOT)).toEqual({ reworded: 0, skipped: "the branch has signed commits" });
    expect(git(ws.dir, "rev-parse", "HEAD")).toBe(forged);
    expect((await creditCoAuthor(ws, { name: "x\nSigned-off-by: y", email: "a@b" })).skipped).toMatch(/plain name/);
  });
});
