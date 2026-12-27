import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Engine } from "../../src/core/engine.js";
import { MemorySecrets } from "../../src/core/gateway.js";
import { Registry } from "../../src/core/modules.js";
import { dispatch } from "../../src/host/commands.js";
import { engineCommands } from "../../src/host/engine-commands.js";
import { defineConnector, defineProvider, type AskRequest, type IntakeItem } from "../../src/sdk/index.js";

/**
 * What the end-to-end tests share: a scratch home with the app's real command table over an engine
 * and a registry of the modules a test gives it, a clock the test moves, and a fake Slack and AI.
 */

const dirs: string[] = [];
const dbs: DatabaseSync[] = [];

/** Closes every database and removes every scratch folder the harness made. Call it from afterEach. */
export function disposeHarness() {
  for (const d of dbs.splice(0)) if (d.isOpen) d.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
}

export const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A scratch folder that is removed with the harness. */
export function scratch(prefix = "ns-e2e-"): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
}

/** A local "origin" (bare) and a checkout of it with one commit pushed to main. */
export function makeRepo(home: string, name: string) {
  const origin = path.join(home, `${name}-origin.git`);
  const checkout = path.join(home, name);
  git(home, "init", "--bare", "-b", "main", origin);
  git(home, "clone", "-q", origin, checkout);
  git(checkout, "config", "user.email", "test@example.test");
  git(checkout, "config", "user.name", "Test");
  fs.writeFileSync(path.join(checkout, "README.md"), `${name}\n`);
  git(checkout, "add", "-A");
  git(checkout, "commit", "-qm", "start");
  git(checkout, "push", "-q", "origin", "HEAD:main");
  return { origin, checkout };
}

export function makeHarness(modules: unknown[], start = new Date(2026, 5, 1, 9, 0, 0)) {
  const home = scratch();
  const db = new DatabaseSync(path.join(home, "night-shift.db"));
  dbs.push(db);
  const reg = new Registry();
  for (const m of modules) reg.register(m as never);
  const clock = { now: start.getTime() };
  const e = new Engine({ db, home, registry: reg, secrets: new MemorySecrets(), clock: () => clock.now, bridge: () => ({ command: process.execPath, args: ["--version"] }) });
  const table = engineCommands({ engine: e, home, modulesDir: path.join(home, "modules"), reloadModules: async () => {} });
  const call = async (cmd: string, args: unknown = {}) => {
    const r = await dispatch(table, cmd, args, { origin: "cli" });
    if (!r.ok) throw new Error(`${cmd}: ${r.error.message}`);
    return r.result as any;
  };
  /** Moves the clock a minute at a time, running what's due, until nothing is left to do. */
  const settle = async (rounds = 12) => {
    for (let i = 0; i < rounds; i++) {
      clock.now += 61_000;
      e.tick();
      await e.idle();
    }
  };
  return { home, db, e, s: e.store, call, settle, clock };
}
export type Harness = ReturnType<typeof makeHarness>;

/** The fake Slack's state: what it offers as new messages, and what was sent through it. */
export interface SlackState {
  items: IntakeItem[];
  replies: { ref: string; text: string }[];
  posts: { channel: string; text: string }[];
  /** What read_channel returns. */
  history: { ts: string; text: string }[];
  /** Emoji added to and taken off messages, in order. */
  reactions?: { ref: string; emoji: string; remove: boolean }[];
}
export const newSlackState = (): SlackState => ({ items: [], replies: [], posts: [], history: [] });

/** A Slack connection type: intake, replies, reactions, and the read_channel and post_message tools. */
export function fakeSlack(state: () => SlackState) {
  return defineConnector({
    kind: "connector",
    type: "slack",
    title: "Fake Slack",
    replyable: true,
    reactable: true,
    intakeQuery: (z) => z.object({ channels: z.array(z.string()).default([]) }),
    create: () => ({
      react: async (origin: { ref: string }, emoji: string, o?: { remove?: boolean }) => void (state().reactions ??= []).push({ ref: origin.ref, emoji, remove: !!o?.remove }),
      tools: () => [
        { name: "read_channel", access: "read", description: "Recent messages.", input: (z) => z.object({ channel: z.string(), limit: z.number().default(30) }) },
        { name: "post_message", access: "write", description: "Posts a message.", input: (z) => z.object({ channel: z.string(), text: z.string() }) },
      ],
      call: async (tool: string, input: any) => {
        if (tool === "read_channel") return state().history;
        if (tool === "post_message") {
          state().posts.push({ channel: input.channel, text: input.text });
          return { ts: `${state().posts.length}.0` };
        }
        throw new Error(`no tool ${tool}`);
      },
      intake: { poll: async () => ({ items: state().items, cursor: null }) },
      reply: async (origin: { ref: string }, text: string) => {
        state().replies.push({ ref: origin.ref, text });
        return { ref: `${origin.ref}/r${state().replies.length}` };
      },
    }),
  });
}

export const say = (ts: string, text: string, channel = "C1"): IntakeItem => ({ ref: `${channel}/${ts}`, title: text.slice(0, 40), body: text, url: `https://slack.example.test/${channel}/${ts}`, version: "1", data: { channel, ts } });

/**
 * A provider that answers each prompt with `answer(prompt)`: an object (an AI Decide's {output, reason}
 * or a text step's fields), or a string for an agent run. It's asked in both ways the engine uses.
 */
export function fakeAi(answer: (prompt: string, kind: "ask" | "run", req: any) => unknown, log: string[] = []) {
  return defineProvider({
    kind: "provider",
    type: "fake-ai",
    title: "Fake AI",
    create: () => ({
      ask: async (req: AskRequest) => {
        log.push(`ask: ${req.prompt.split("\n")[0]!.slice(0, 60)}`);
        const value = answer(req.prompt, "ask", req);
        return { value, model: "fake-1", usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.001, costSource: "vendor" as const } };
      },
      run: async (req: any) => {
        log.push(`run: ${req.prompt.split("\n")[0]!.slice(0, 60)}`);
        const a = answer(req.prompt, "run", req);
        const text = typeof a === "string" ? a : `Done.\n${JSON.stringify(a)}`;
        return { text, sessionId: req.sessionId, usage: { costUsd: 0.05, costSource: "vendor" as const } };
      },
    }),
  });
}
