import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BUILTINS } from "../src/builtin/index.js";
import type { ConnectorImpl, ConnectorType, ToolDef } from "../src/sdk/index.js";
import { FUNCTION_CONTRACT, STEP_CONTRACT, contractOf, repeatable } from "../src/core/step-contract.js";
import { markCallError, marksOf, outageOf } from "../src/core/step-errors.js";
import { BUILT_IN_FUNCTIONS } from "../src/core/validate.js";
import { STEP_KINDS } from "../src/core/graph.js";

/** docs/STEP-STANDARD.md against the code. When one of these fails, decide which of the two is right; don't just edit the test. */

const doc = fs.readFileSync("docs/STEP-STANDARD.md", "utf8").replace(/\r\n/g, "\n");
const section = (title: string) => doc.split(`\n## ${title}\n`)[1]?.split("\n## ")[0] ?? "";
const rows = (title: string) =>
  Object.fromEntries(
    section(title)
      .split("\n")
      .filter((l) => /^\| `/.test(l))
      .map((l) => l.split("|").slice(1, -1).map((c) => c.trim()))
      .map(([name, ...rest]) => [name!.replace(/`/g, ""), rest]),
  );

describe("the step standard", () => {
  it("has a row for every step kind that says what the engine does", () => {
    const words = {
      restart: { rerun: "runs again", ask: "asks you" },
      stopped: { abort: "stops at once", finish: "finishes first" },
      limit: { engine: "Night Shift's", provider: "the AI account's", none: "none: it only waits" },
    };
    const want = Object.fromEntries(Object.entries(STEP_CONTRACT).map(([k, c]) => [k, [c.writes ? "yes" : "no", words.restart[c.restart], words.stopped[c.stopped], words.limit[c.limit]]]));
    expect(rows("Step kinds")).toEqual(want);
    expect(Object.keys(STEP_CONTRACT).sort()).toEqual([...STEP_KINDS].sort());
  });

  it("has a row for every built-in function", () => {
    const got = Object.fromEntries(Object.entries(rows("Built-in functions")).map(([k, r]) => [k, r.slice(0, 2)]));
    expect(got).toEqual(Object.fromEntries(Object.entries(FUNCTION_CONTRACT).map(([k, c]) => [k, [c.repeatable ? "yes" : "no", c.restart === "ask" ? "asks you" : "runs again"]])));
    expect(Object.keys(FUNCTION_CONTRACT).sort()).toEqual(Object.keys(BUILT_IN_FUNCTIONS).sort());
  });

  it("numbers its rules, and the code refers to rules that exist", () => {
    const rules = [...section("The rules").matchAll(/^### (\d+)\. /gm)].map((m) => Number(m[1]));
    expect(rules).toEqual(rules.map((_, i) => i + 1));
    for (const f of ["engine", "join-failure", "step-errors", "step-contract"]) {
      const src = fs.readFileSync(`src/core/${f}.ts`, "utf8");
      for (const m of src.matchAll(/STEP-STANDARD\.md, rules? (\d+)(?: to (\d+))?/g)) for (const n of [m[1], m[2]]) if (n) expect(rules).toContain(Number(n));
    }
  });

  it("CLAUDE.md sends whoever changes a step here", () => {
    expect(fs.readFileSync("CLAUDE.md", "utf8")).toContain("docs/STEP-STANDARD.md");
  });

  it("an action that could do something twice is never rerun by itself", () => {
    expect(STEP_CONTRACT.action.restart).toBe("ask");
    expect(contractOf({ kind: "action", function: "someones-module" }).restart).toBe("ask");
    expect(contractOf({ kind: "action", function: "reply-to-source" }).restart).toBe("ask");
    expect(contractOf({ kind: "action", function: "open-prs" }).restart).toBe("rerun");
    expect(contractOf({ kind: "monitor", function: "watch-prs" }).restart).toBe("rerun");
    expect(repeatable({ kind: "action" })).toBe(false);
    expect(repeatable({ kind: "monitor" })).toBe(true);
  });
});

/** Every write tool of the built-in connectors, by "connector.tool". */
async function writeTools() {
  const settings: Record<string, object> = { folder: { dir: os.tmpdir(), watch: false }, freshdesk: { domain: "x" }, slack: { socketMode: false }, "azure-devops": { organization: "x" }, email: { host: "x", from: "a@b.test", to: ["a@b.test"] } };
  const out: Record<string, ToolDef> = {};
  for (const m of BUILTINS as ConnectorType[]) {
    if (m.kind !== "connector" || m.type === "mcp" || m.type === "script") continue;
    const parsed = m.configSchema ? m.configSchema(z).safeParse(settings[m.type] ?? {}) : { success: true, data: {} };
    expect(parsed.success, `${m.type}: ${JSON.stringify(parsed)}`).toBe(true);
    const c: ConnectorImpl = await m.create({ id: m.type, name: m.type, config: parsed.data as never, secret: async () => "x", log: () => {}, z });
    for (const t of await c.tools()) if (t.access === "write") out[`${m.type}.${t.name}`] = t;
    await c.close?.();
  }
  return out;
}

/**
 * Write tools that make nothing a trigger could take in, and why. A tool that opens, writes or moves
 * something belongs under `creates` instead: without it, a pipeline that watches the same place takes
 * its own output in again and again.
 */
const MAKES_NOTHING: Record<string, string> = {
  "folder.delete": "the file goes to the folder's trash, which intake never shows",
  "github.link_issues": "changes issues that are there already",
  "github.approve_pr": "changes a pull request that's there already",
  "github.merge_pr": "changes a pull request that's there already",
  "github.close_pr": "changes a pull request that's there already",
  "github.delete_comment": "removes",
  "github.delete_branch": "removes",
  "azure-devops.link_issues": "changes work items that are there already",
  "azure-devops.approve_pr": "changes a pull request that's there already",
  "azure-devops.merge_pr": "changes a pull request that's there already",
  "azure-devops.close_pr": "changes a pull request that's there already",
  "azure-devops.delete_comment": "removes",
  "azure-devops.delete_branch": "removes",
  "webhook.send": "nothing takes work in from a webhook",
  "discord.send": "a notice: Discord's intake never takes messages by webhooks or bots",
  "email.send": "nothing takes work in from email",
  "freshdesk.delete_note": "removes",
  "slack.send": "a notice: Slack's intake never takes the bot's own messages",
  "slack.delete_message": "removes",
  "slack.upload_file": "Slack's intake never takes the bot's own messages",
};

describe("what a connector's write tools make never comes back as new work", () => {
  it("each says what it makes, or why there's nothing to say", async () => {
    const tools = await writeTools();
    const silent = Object.keys(tools).filter((k) => !tools[k]!.creates && !tools[k]!.repeatable);
    expect(silent.sort()).toEqual(Object.keys(MAKES_NOTHING).sort());
  });

  it("a file the Folder connection puts somewhere is the one it says it made", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-standard-"));
    try {
      const { default: folder } = await import("../src/connectors/folder.js");
      const c = (await folder.create({ id: "f", name: "F", config: folder.configSchema!(z).parse({ dir, watch: false, settleMs: 0 }), secret: async () => undefined, log: () => {}, z })) as ConnectorImpl;
      // A file written this very moment may count as still being written.
      const files = async () => (await new Promise((r) => setTimeout(r, 30)), new Map((await c.intake!.poll({}, null)).items.map((i) => [i.ref, i.version])));
      fs.writeFileSync(path.join(dir, "a.txt"), "a");
      let kept = "";
      const input: Record<string, () => object> = {
        write: () => ({ path: "./new/../w.txt", content: "w" }),
        append: () => ({ path: "a.txt", content: "+" }),
        move: () => ({ from: "w.txt", to: "in//w.txt" }),
        copy: () => ({ from: "a.txt", to: "in/copy.txt" }),
        rename: () => ({ path: "in/copy.txt", name: "renamed.txt" }),
        delete: () => ({ path: "a.txt" }),
        restore: () => ({ backup: kept, path: "back.txt" }),
      };
      const tools = (await c.tools()).filter((t) => t.access === "write");
      expect(Object.keys(input).sort()).toEqual(tools.map((t) => t.name).sort());
      for (const [name, make] of Object.entries(input)) {
        const before = await files();
        const r = (await c.call(name, make(), { workId: 1 })) as Record<string, unknown>;
        if (name === "delete") kept = String(r.trash);
        const appeared = [...(await files())].filter(([ref, version]) => before.get(ref) !== version).map(([ref]) => ref);
        const made = tools.find((t) => t.name === name)!.creates?.ref?.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(r[k]));
        expect(appeared, name).toEqual(name === "delete" ? [] : [made]);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("what a failed call means", () => {
  const e = (x: object) => Object.assign(new Error("x"), x);
  it("tells not reached, no answer and refused apart", () => {
    expect(outageOf(e({ status: 503 }))).toBe("not-sent");
    expect(outageOf(new TypeError("fetch failed", { cause: e({ code: "ENOTFOUND" }) }))).toBe("not-sent");
    expect(outageOf(new TypeError("fetch failed", { cause: e({ code: "ECONNRESET" }) }))).toBe("no-answer");
    expect(outageOf(e({ status: 504 }))).toBe("no-answer");
    expect(outageOf(e({ name: "TimeoutError" }))).toBe("no-answer");
    expect(outageOf(e({ status: 422 }))).toBeNull();
    expect(outageOf(new Error("x"))).toBeNull();
  });

  it("only a write that can't be repeated is given up on", () => {
    expect(marksOf(markCallError(e({ status: 504 }), { write: true }))).toEqual({ retry: false });
    expect(marksOf(markCallError(e({ status: 504 }), { write: true, repeatable: true }))).toEqual({ unavailable: true });
    expect(marksOf(markCallError(e({ status: 504 }), { write: false }))).toEqual({ unavailable: true });
    expect(marksOf(markCallError(e({ status: 503 }), { write: true }))).toEqual({ unavailable: true });
    expect(marksOf(markCallError(e({ status: 422 }), { write: true }))).toEqual({});
  });
});
