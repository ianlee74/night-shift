import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import type { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { defineConnector, defineProvider, type FunctionModule, type IntakeItem } from "../src/sdk/index.js";

/**
 * An engine over one connection ("svc") whose every call a test decides: `write` steps are named by
 * their `id`, and `does[id]` says what each gives back (or throws). A fake clock, and no AI.
 */

const dirs: string[] = [];
const dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs.splice(0)) if (d.isOpen) d.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

type Does = Record<string, (input?: any) => unknown>;
export const act = (id: string, more: object = {}) => ({ id, name: id.toUpperCase(), kind: "action", connector: "svc", tool: "write", input: { id }, ...more });
export const ask = (id = "ask") => ({ id, name: id.toUpperCase(), kind: "ask", question: "OK?", outputs: ["yes"] });
/** in → a → b → …, each by `done`. */
export const line = (...ids: string[]) => ids.map((to, i) => (i ? { from: ids[i - 1]!, output: "done", to } : { from: "in", to }));
export const one = (ref = "1", more: Partial<IntakeItem> = {}): IntakeItem => ({ ref, title: `Item ${ref}`, body: "", version: "1", ...more });

export function engineWith(pipeline: Record<string, unknown>, o: { functions?: FunctionModule[]; items?: IntakeItem[] } = {}) {
  const calls: string[] = [];
  const does: Does = {};
  const src: { items: IntakeItem[]; poll?: () => Promise<void>; problem?: string } = { items: o.items ?? [one()] };
  const svc = defineConnector({
    kind: "connector",
    type: "svc",
    title: "Service",
    intakeQuery: (z) => z.object({}).loose(),
    create: () => ({
      tools: () => [
        { name: "write", access: "write", description: "Writes", input: (z) => z.object({ id: z.string() }).loose() },
        { name: "undo_write", access: "write", description: "Undoes a write", input: (z) => z.object({ id: z.string() }).loose() },
        { name: "look", access: "read", description: "Reads", input: (z) => z.object({ id: z.string() }) },
      ],
      call: async (tool, input: any) => {
        const k = tool === "undo_write" ? `undo:${input.id}` : input.id;
        calls.push(k);
        return (await does[k]?.(input)) ?? { ok: true };
      },
      intake: {
        poll: async () => {
          const items = src.items;
          await src.poll?.();
          return { items, cursor: null, ...(src.problem ? { problem: src.problem } : {}) };
        },
      },
    }),
  });
  const ai = defineProvider({ kind: "provider", type: "no-ai", title: "AI", create: () => ({ ask: async () => ({ value: {}, model: "m", usage: {} }) }) });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-eng-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: new Date(2026, 5, 1, 9, 0, 0).getTime() };
  const reg = new Registry();
  for (const m of [svc, ai, ...(o.functions ?? [])]) reg.register(m);
  /** Another engine on the same data: what a restart gives. */
  const make = () => new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => clock.now });
  const e = make();
  e.store.putConfig("connector", { id: "svc", name: "Service", type: "svc", config: {}, enabled: true });
  e.store.putConfig("provider", { id: "ai", name: "AI", type: "no-ai", config: {}, isDefault: true });
  const config = { id: "p", name: "P", running: true, retries: [], triggers: [{ id: "in", kind: "connector", connector: "svc", intervalSec: 60 }], ...pipeline } as unknown as PipelineConfig;
  const put = (more: Record<string, unknown> = {}) => e.store.putConfig("pipeline", { ...config, ...more } as PipelineConfig);
  put();
  /** Rounds of the scheduler, each waiting for its steps. */
  const settle = async (rounds = 6, on = e) => {
    for (let i = 0; i < rounds; i++) {
      on.tick();
      await on.idle();
    }
  };
  /** Rounds that don't wait, for steps that hang on purpose. */
  const spin = async (rounds = 6, on = e) => {
    for (let i = 0; i < rounds; i++) {
      on.tick();
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const items = () => e.store.listWork({ limit: 50 }).sort((a, b) => a.id - b.id);
  const text = (id: number, on = e) => on.store.timeline(id).map((t: { text: string }) => t.text).join("\n");
  const needs = (id?: number) => e.store.listNeeds({ open: true, ...(id ? { workId: id } : {}) });
  return { e, db, dir, clock, calls, does, src, config, put, make, settle, spin, items, item: () => items()[0]!, text, needs, branches: (id: number) => e.runs.branches(id).map((b) => `${b.step}:${b.status}`) };
}
