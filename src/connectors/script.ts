import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { defineConnector, type IntakeItem } from "../sdk/index.js";
import { killTree } from "../github/exec.js";
import { startOf } from "./program.js";

/**
 * Script connector: runs a program the owner chose on each intake check and takes the work items
 * it prints. Lets a pipeline watch any source Night Shift has no connector for, with no AI involved.
 *
 * - The program is started directly with an argument list (never through a shell; see program.ts
 *   for Windows' `.cmd` files).
 * - Output is a JSON array, or JSON lines (one object per line), of {ref, title, body?, url?, data?, version?}.
 *   The script may print everything every time: each ref is taken in once.
 * - A non-zero exit, a timeout or output that isn't valid takes nothing in; the check fails with a
 *   short reason (logged, shown as needing attention) and the status says what went wrong.
 * - Secret values are filled into environment settings and scrubbed from anything logged.
 */

const MAX_OUT = 10 * 1024 * 1024;
const MAX_ERR = 64 * 1024;
const SNIPPET = 500;

export const ITEM_FORMAT =
  "Each work item is a JSON object with ref (a stable id, the same every time the item is printed), title, and optionally body (the description), url, version (change it when the item changes) and data (anything else).";

interface ScriptConfig {
  command: string;
  args: string[];
  cwd?: string;
  env: Record<string, string>;
  secretEnv: Record<string, string>;
  timeoutSec: number;
}

interface ScriptQuery {
  args?: string[];
}

/** Reads a script's output: a JSON array, or JSON lines. Throws on anything that isn't a valid item. */
export function parseItems(out: string): IntakeItem[] {
  const text = out.replace(/^﻿/, "").trim();
  if (!text) return [];
  let raw: unknown[];
  if (text.startsWith("[")) {
    let v: unknown;
    try {
      v = JSON.parse(text);
    } catch (e) {
      throw new Error(`the output starts with [ but isn't a valid JSON array (${(e as Error).message})`);
    }
    if (!Array.isArray(v)) throw new Error("the output isn't a JSON array");
    raw = v;
  } else {
    raw = [];
    const lines = text.split(/\r?\n/);
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      try {
        raw.push(JSON.parse(line));
      } catch {
        throw new Error(`line ${i + 1} of the output isn't valid JSON`);
      }
    });
  }
  const seen = new Set<string>();
  return raw.map((v, i) => {
    const n = `item ${i + 1}`;
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`${n} isn't a JSON object`);
    const o = v as Record<string, unknown>;
    const ref = typeof o.ref === "number" ? String(o.ref) : o.ref;
    if (typeof ref !== "string" || !ref.trim()) throw new Error(`${n} has no ref`);
    if (seen.has(ref)) throw new Error(`${n} repeats the ref "${ref.slice(0, 100)}"`);
    seen.add(ref);
    if (typeof o.title !== "string" || !o.title.trim()) throw new Error(`${n} (ref "${ref.slice(0, 100)}") has no title`);
    for (const k of ["body", "url", "version"] as const)
      if (o[k] !== undefined && o[k] !== null && typeof o[k] !== "string") throw new Error(`${n} (ref "${ref.slice(0, 100)}"): ${k} must be text`);
    const item: IntakeItem = { ref, title: o.title };
    if (typeof o.body === "string") item.body = o.body;
    if (typeof o.url === "string") item.url = o.url;
    if (typeof o.version === "string") item.version = o.version;
    if (o.data !== undefined) item.data = o.data;
    return item;
  });
}

export default defineConnector({
  kind: "connector",
  type: "script",
  title: "Script",
  description: "Runs a program or script of yours on each check and takes in the work items it prints. No AI is used.",
  secrets: ["token", "password"],
  secretHelp: {
    token: "Optional. A key or token the script needs. It reaches the script only through Secret environment settings.",
    password: "Optional. A second secret the script needs, e.g. a password. It reaches the script only through Secret environment settings.",
  },
  changedItems: "ignore",
  configSchema: (z) =>
    z.object({
      command: z
        .string()
        .min(1, "Choose the program to run")
        .describe(
          "The program to run, e.g. node, python, powershell or the full path to a program. It is started directly, not through a command prompt, so put each extra word in Arguments. A script file can't be started on its own: choose the program that runs it, e.g. node or python, and put the script's path in Arguments. (On Windows a .cmd or .bat file works, if its arguments have none of \" % ! ^ & | < >.) On each check the program must print its work items: a JSON array, or one item per line (JSON lines); printing nothing means there's no new work. " +
            ITEM_FORMAT +
            " It may print every item every time: each ref becomes work only once. What it writes to its error output is only used to explain a failure. If it exits with an error, takes too long, or prints anything that isn't valid, nothing is taken in that time.",
        )
        .meta({ title: "Program" }),
      args: z
        .array(z.string().describe("One argument, exactly as the program should receive it."))
        .default([])
        .describe("The words passed to the program, one per entry, e.g. check-inbox.js. Leave it empty for none.")
        .meta({ title: "Arguments" }),
      cwd: z
        .string()
        .optional()
        .describe("The folder the program runs in. Left empty, it runs in Night Shift's own folder.")
        .meta({ title: "Run in folder" }),
      timeoutSec: z
        .number()
        .int("Type a whole number of seconds")
        .min(1, "Use 1 to 3600 seconds")
        .max(3600, "Use 1 to 3600 seconds")
        .default(60)
        .describe("How many seconds the program may take on each check. If it takes longer it is stopped and nothing is taken in that time.")
        .meta({ title: "Time limit (seconds)" }),
      env: z
        .record(z.string(), z.string().describe("The setting's value."))
        .default({})
        .describe("Extra environment settings the program gets, as name and value. Don't put passwords or keys here; use Secret environment settings.")
        .meta({ title: "Environment settings" }),
      secretEnv: z
        .record(z.string(), z.enum(["token", "password"]).describe("Which of this connector's secrets holds the value: token or password."))
        .default({})
        .describe("Environment settings filled from this connector's secrets. Give the setting's name (e.g. API_KEY) and which secret holds its value. Secret values are never written to the log.")
        .meta({ title: "Secret environment settings" }),
    }),
  intakeQuery: (z) =>
    z
      .object({
        args: z
          .array(z.string().describe("One argument, exactly as the program should receive it."))
          .optional()
          .describe("Words added after the connector's own Arguments for this pipeline, e.g. a queue name, so one script can feed several pipelines. Leave it empty to add none.")
          .meta({ title: "Extra arguments" }),
      })
      .describe("How this pipeline runs the script.")
      .meta({ title: "Script options" }),
  create(ctx) {
    const cfg = ctx.config as ScriptConfig;
    let last: { ok: boolean; detail: string } | null = null;

    const run = async (extra: string[]) => {
      const env: Record<string, string> = { ...(process.env as Record<string, string>), ...cfg.env };
      const secrets: string[] = [];
      for (const [k, name] of Object.entries(cfg.secretEnv)) {
        const v = await ctx.secret(name);
        if (v === undefined || v === "") throw new Error(`the "${name}" secret isn't set (needed for ${k})`);
        env[k] = v;
        secrets.push(v);
      }
      const scrub = (s: string) => secrets.reduce((acc, v) => (v.length >= 3 ? acc.split(v).join("[secret]") : acc), s);
      const cwd = cfg.cwd ? path.resolve(cfg.cwd) : undefined;
      if (cwd && !fs.existsSync(cwd)) throw new Error(`the folder ${cwd} doesn't exist`);

      const res = await new Promise<{ code: number | null; signal: string | null; out: string; err: string }>((resolve, reject) => {
        let child: ReturnType<typeof spawn>;
        try {
          const to = startOf(cfg.command, [...cfg.args, ...extra], env, cwd);
          child = spawn(to.file, to.args, { cwd, env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], windowsVerbatimArguments: to.windowsVerbatimArguments });
        } catch (e) {
          return reject(new Error(`can't start ${cfg.command}: ${scrub((e as Error).message)}`));
        }
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        let outLen = 0;
        let errLen = 0;
        let done = false;
        const finish = (f: () => void) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          f();
        };
        const timer = setTimeout(() => {
          killTree(child);
          finish(() => reject(new Error(`the program took longer than ${cfg.timeoutSec} seconds and was stopped`)));
        }, cfg.timeoutSec * 1000);
        child.stdout!.on("data", (b: Buffer) => {
          outLen += b.length;
          if (done) return;
          if (outLen > MAX_OUT) {
            killTree(child);
            finish(() => reject(new Error(`the program printed more than ${MAX_OUT / 1024 / 1024} MB`)));
          } else out.push(b);
        });
        child.stderr!.on("data", (b: Buffer) => {
          if (errLen < MAX_ERR) err.push(b);
          errLen += b.length;
        });
        child.on("error", (e) => finish(() => reject(new Error(`can't start ${cfg.command}: ${scrub(e.message)}`))));
        child.on("close", (code, signal) =>
          finish(() => resolve({ code, signal, out: Buffer.concat(out).toString("utf8"), err: Buffer.concat(err).toString("utf8") })),
        );
      });

      if (res.code !== 0) {
        const why = scrub(res.err.trim() || res.out.trim()).slice(-SNIPPET);
        throw new Error(`the program exited with ${res.code ?? res.signal}${why ? `: ${why}` : ""}`);
      }
      try {
        return parseItems(res.out);
      } catch (e) {
        throw new Error(`the program's output isn't valid: ${scrub((e as Error).message)}`);
      }
    };

    return {
      tools: () => [],
      async call(tool) {
        throw new Error(`${ctx.name} has no tool "${tool}"`);
      },
      intake: {
        async poll(query) {
          const q = (query ?? {}) as ScriptQuery;
          try {
            const items = await run(q.args ?? []);
            last = { ok: true, detail: `last check found ${items.length} item${items.length === 1 ? "" : "s"}` };
            return { items, cursor: null };
          } catch (e) {
            const msg = (e as Error).message;
            last = { ok: false, detail: msg };
            ctx.log(`check failed: ${msg}`);
            throw new Error(msg);
          }
        },
      },
      async status() {
        if (cfg.cwd && !fs.existsSync(path.resolve(cfg.cwd))) return { ok: false, detail: `the folder ${path.resolve(cfg.cwd)} doesn't exist` };
        for (const [k, name] of Object.entries(cfg.secretEnv))
          if (!(await ctx.secret(name))) return { ok: false, detail: `the "${name}" secret isn't set (needed for ${k})` };
        return last ?? { ok: true, detail: `runs ${path.basename(cfg.command)}; not checked yet` };
      },
    };
  },
});
