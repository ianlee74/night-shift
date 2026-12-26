import path from "node:path";
import { z } from "zod";
import type { Access, CallCtx, CallOrigin, ConnectorHandle, ConnectorImpl, ToolDef, UndoHint } from "../sdk/index.js";
import type { ConnectorConfig } from "./config.js";
import type { Registry } from "./modules.js";
import { SharedCalls } from "./shared-calls.js";
import { withSignal } from "./call-signal.js";
import { cant, markCallError, marksOf, nameNotFound, outageOf, settleError } from "./step-errors.js";

/**
 * The one door to connectors. Worker code, approved actions and (from milestone 3) the MCP bridge
 * all call tools through `call()`, which checks the grant every time: no grant, no call; a read
 * grant never runs a write tool; a dry run never writes.
 */

export interface Secrets {
  get(name: string): Promise<string | undefined>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
  list(): Promise<string[]>;
}

export class MemorySecrets implements Secrets {
  private m = new Map<string, string>();
  async get(n: string) {
    return this.m.get(n);
  }
  async set(n: string, v: string) {
    this.m.set(n, v);
  }
  async delete(n: string) {
    this.m.delete(n);
  }
  async list() {
    return [...this.m.keys()];
  }
}

export const secretName = (scope: "connector" | "worker" | "provider" | "project", id: string, name: string) => `${scope}:${id}:${name}`;

export interface ToolCallLog {
  workId?: number;
  stepRun?: number;
  connector: string;
  tool: string;
  access: Access;
  input: unknown;
  result?: unknown;
  ok: boolean;
  error?: string;
  ms: number;
}

export class GrantError extends Error {
  code = "not_allowed";
  /** Only a change of settings lets it through: a retry can't help. */
  readonly retry = false;
}

/** Who is calling: a step (or Night Shift's own tools), with the connections it may use. */
export interface Grantee {
  id: string;
  name: string;
  grants: { connector: string; access: Access }[];
}

export interface Principal {
  worker: Grantee;
  /** The step run the call is made for (its tool calls are logged with it). */
  stepRun?: number;
  dryRun?: boolean;
  /** The caller can start over after any of its writes (a built-in function that skips what's done), so one with no answer is tried again. */
  repeatable?: boolean;
  /** The step's stop signal: it ends the reads it's waiting on, and starts no more writes. A write that's under way finishes. */
  signal?: AbortSignal;
  /** The work item the call is for, so connectors can keep per-item limits. */
  workId?: number;
  /** The pipeline the call is made for: it reaches only what that pipeline uses of the connector. */
  pipeline?: string;
}

/** The folder a connection keeps its own files in. */
export const connectorDir = (home: string, id: string) => path.join(home, "connectors", encodeURIComponent(id).replaceAll(".", "%2E"));

const stopped = () => Object.assign(new Error("Stopped"), { code: "aborted" });

/** Waits for a read only until the step is stopped, whether or not the connector listens to the signal. */
function untilStopped<T>(signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
  if (!signal) return run();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(stopped());
    signal.addEventListener("abort", onAbort, { once: true });
    run()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** A tool's input, checked. What's wrong with it stays wrong, so it isn't retried. */
function checkInput(t: ToolDef, connector: string, input: unknown): unknown {
  if (!t.input) return input;
  const r = t.input(z).safeParse(input ?? {});
  if (!r.success) throw cant(`${t.name} on "${connector}" has bad input: ${z.prettifyError(r.error)}`, r.error);
  return r.data;
}

export class Gateway {
  private live = new Map<string, Promise<ConnectorImpl>>();
  /** The instances already made, by the same keys, for questions that can't wait (`liveIntake`). */
  private made = new Map<string, ConnectorImpl>();
  /** Calls the instances of one connection share (see `ctx.shared`). */
  readonly shared = new SharedCalls();

  constructor(
    private readonly registry: Registry,
    private readonly getConnector: (id: string) => ConnectorConfig | undefined,
    private readonly secrets: Secrets,
    private readonly log: (m: string) => void,
    /** A connector says its intake has something new. */
    private readonly onChanged: (id: string) => void = () => {},
    /** What a pipeline uses of a connector (its `uses` setting). None: the connector as it is. */
    private readonly useOf: (pipeline: string, connector: string) => unknown = () => undefined,
    /** Night Shift's own folder, for connectors that keep something on disk. */
    private readonly home?: string,
  ) {}

  /** Told about every tool call, for the run's log. */
  onCall?: (c: ToolCallLog) => void;

  /** Told just before a write is made, so that it's on record whatever happens next. What it returns is told how the write ended. */
  onWrite?: (c: { workId?: number; connector: string; tool: string; input: unknown }) => (r: { result?: unknown; error?: unknown }) => void;

  /** Says why a pipeline may not use a connection (its project leaves it out), or null. */
  refuse?: (pipeline: string, connector: string) => string | null;

  /** Says why a connection may not start its program (the owner hasn't approved it), or null. */
  blocked?: (c: { id: string; name: string; type: string; config?: unknown }) => string | null;

  /** Told when a write for a work item says how to undo it (the result's `undo`). */
  onUndo?: (workId: number, connector: string, tool: string, hints: UndoHint[]) => void;

  /**
   * Told when a write for a work item went through and nothing says how to reverse it: the tool has no
   * `undo` or `creates`, and its result gave no `undo`. Cancel lists it as not undone.
   */
  onNoUndo?: (workId: number, connector: string, tool: string, input: unknown) => void;
  /**
   * Told just before a write that can be undone changes something. What it returns is told how that
   * ended; `lost` means nobody knows whether it happened.
   */
  onWriting?: (workId: number, connector: string, hint: UndoHint) => (lost: boolean) => void;

  /** Whether a connection has worked since its settings were last saved. */
  worked?: (connector: string) => boolean;

  /** The item a call is for, as Night Shift took it in: connectors use it to hold back text from people outside a public repo. */
  originOf?: (workId: number) => CallOrigin | undefined;

  /**
   * The running instance for a connector, created on first use. A pipeline that says what it uses
   * of the connector gets its own instance that reaches only that; every other caller shares one.
   */
  instance(id: string, pipeline?: string): Promise<ConnectorImpl> {
    const refused = pipeline ? this.refuse?.(pipeline, id) : null;
    if (refused) return Promise.reject(new GrantError(refused));
    const use = pipeline ? this.useFor(id, pipeline) : undefined;
    const key = use !== undefined ? `${id}\n${pipeline}` : id;
    let p = this.live.get(key);
    if (!p) {
      const made = this.create(id, use);
      p = made;
      this.live.set(key, made);
      made.then(
        (i) => this.live.get(key) === made && this.made.set(key, i),
        () => this.live.delete(key),
      );
    }
    return p;
  }

  /**
   * Whether the connector's intake, as this pipeline uses it, hears about new work live right now
   * (see `intake.live`). False until its instance has been made, e.g. before the first check.
   */
  liveIntake(id: string, pipeline?: string): boolean {
    const use = pipeline ? this.useFor(id, pipeline) : undefined;
    const i = this.made.get(use !== undefined ? `${id}
${pipeline}` : id);
    try {
      return !!i?.intake?.live?.();
    } catch {
      return false;
    }
  }

  /** Whether the connector's instance, as this pipeline uses it, has been made (so {@link onePassIntake} can tell). */
  isMade(id: string, pipeline?: string): boolean {
    const use = pipeline ? this.useFor(id, pipeline) : undefined;
    return this.made.has(use !== undefined ? `${id}\n${pipeline}` : id);
  }

  /** Whether what the connector's intake returns might not come back in a later check (see `intake.onePass`). */
  onePassIntake(id: string, pipeline?: string): boolean {
    const use = pipeline ? this.useFor(id, pipeline) : undefined;
    const intake = this.made.get(use !== undefined ? `${id}\n${pipeline}` : id)?.intake;
    try {
      return !!(intake?.onePass ? intake.onePass() : intake?.live?.());
    } catch {
      return false;
    }
  }

  /** The key a poll for `query` would be shared under for this pipeline's instance (made already), or null (see `intake.shareKey`). */
  shareKey(id: string, pipeline: string, query: unknown): string | null {
    try {
      if (this.refuse?.(pipeline, id)) return null;
      const use = this.useFor(id, pipeline);
      // Only an instance already made can say; a connection not used yet is checked once first.
      const i = this.made.get(use !== undefined ? `${id}\n${pipeline}` : id);
      return i?.intake?.shareKey?.(query) ?? null;
    } catch {
      return null;
    }
  }

  /** What the pipeline uses of this connector, when the connector's type takes such a setting and one is set. */
  private useFor(id: string, pipeline: string): unknown {
    const c = this.getConnector(id);
    if (!c || !this.registry.connectors.get(c.type)?.forPipeline) return undefined;
    return this.useOf(pipeline, id) ?? undefined;
  }

  private async create(id: string, use?: unknown): Promise<ConnectorImpl> {
    const c = this.getConnector(id);
    if (!c) throw cant(`No connector "${id}"`);
    if (!c.enabled) throw cant(`Connector "${c.name}" is turned off`);
    const blocked = this.blocked?.(c);
    if (blocked) throw cant(blocked);
    const type = this.registry.connectors.get(c.type);
    if (!type) throw cant(`Connector type "${c.type}" isn't installed`);
    const whole = type.configSchema ? type.configSchema(z).parse(c.config) : c.config;
    const config = use !== undefined ? type.forPipeline!(whole, type.pipelineSchema ? type.pipelineSchema(z).parse(use) : use) : whole;
    return type.create({
      id: c.id,
      name: c.name,
      config,
      secret: (n) => this.secrets.get(secretName("connector", c.id, n)),
      log: (m) => this.log(`[${c.id}] ${m}`),
      z,
      changed: () => this.onChanged(c.id),
      // Only the connection itself: a copy narrowed for a pipeline would write the same files.
      ...(this.home && use === undefined ? { dataDir: connectorDir(this.home, c.id) } : {}),
      shared: this.shared.for(c.id),
    });
  }

  /** Drops a connector's running instances (the shared one and each pipeline's) after its config changes. */
  async reset(id: string) {
    this.shared.clear(id);
    await this.drop((key) => key === id || key.startsWith(`${id}\n`));
  }

  /** Drops the instances made for one pipeline, after what it uses changes. */
  async resetPipeline(pipeline: string) {
    await this.drop((key) => key.endsWith(`\n${pipeline}`));
  }

  async closeAll() {
    this.shared.clearAll();
    await this.drop(() => true);
  }

  private async drop(which: (key: string) => boolean) {
    const gone = [...this.live.entries()].filter(([key]) => which(key));
    for (const [key] of gone) {
      this.live.delete(key);
      this.made.delete(key);
    }
    await Promise.all(gone.map(([, p]) => p.then((i) => i.close?.()).catch(() => {})));
  }

  grantOf(worker: Grantee, connector: string): Access | undefined {
    const gs = worker.grants.filter((g) => g.connector === connector);
    if (!gs.length) return undefined;
    return gs.some((g) => g.access === "write") ? "write" : "read";
  }

  async tool(connector: string, tool: string, pipeline?: string): Promise<ToolDef> {
    const t = (await (await this.instance(connector, pipeline)).tools()).find((x) => x.name === tool);
    if (!t) throw cant(`Connector "${connector}" has no tool "${tool}"`);
    return t;
  }

  /** Checks a proposed write before it's shown for approval. */
  async checkProposal(p: Principal, connector: string, tool: string, input?: unknown) {
    const t = await this.tool(connector, tool, p.pipeline);
    const g = this.grantOf(p.worker, connector);
    if (!g) throw new GrantError(`${p.worker.name} has no grant for connector "${connector}"`);
    if (t.access === "write" && g !== "write") throw new GrantError(`${p.worker.name} has only read access to "${connector}", and ${tool} writes`);
    if (t.input) {
      const r = t.input(z).safeParse(input ?? {});
      if (!r.success) throw new Error(`Proposed ${tool} on "${connector}" has bad input: ${z.prettifyError(r.error)}`);
    }
  }

  async call(p: Principal, connector: string, tool: string, input: unknown): Promise<unknown> {
    const g = this.grantOf(p.worker, connector);
    if (!g) throw new GrantError(`${p.worker.name} has no grant for connector "${connector}"`);
    const t = await this.tool(connector, tool, p.pipeline);
    if (t.access === "write" && g !== "write") throw new GrantError(`${p.worker.name} has only read access to "${connector}", and ${tool} writes`);
    if (t.access === "write" && p.dryRun) throw new GrantError(`Dry run: ${tool} on "${connector}" would write, so it was not run`);
    const parsed = checkInput(t, connector, input);
    if (p.signal?.aborted) throw stopped();
    const signal = t.access === "read" ? p.signal : undefined;
    const settle: ((lost: boolean) => void)[] = [];
    const willUndo = t.access === "write" && p.workId !== undefined && this.onWriting ? (h: UndoHint) => void settle.push(this.onWriting!(p.workId!, connector, h)) : undefined;
    const ctx: CallCtx = { ...this.ctxFor(p.workId, p.worker.id), ...(signal ? { signal } : {}), ...(willUndo ? { willUndo } : {}) };
    const r = await this.logged({ workId: p.workId, stepRun: p.stepRun, connector, tool, access: t.access, input: parsed }, () => untilStopped(signal, () => this.instance(connector, p.pipeline).then((i) => withSignal(signal, () => i.call(tool, parsed, ctx)))), t.repeatable || p.repeatable).catch((e) => {
      const lost = outageOf(e) === "no-answer";
      for (const f of settle) f(lost);
      throw e;
    });
    for (const f of settle) f(false);
    if (t.access !== "write" || p.workId === undefined) return r;
    let hints: UndoHint[] = [];
    let rest = r;
    // A result with `undo` said how to reverse itself, even when that's nothing (labels that were all there already).
    const said = !!r && typeof r === "object" && "undo" in r;
    if (said) {
      const { undo, ...others } = r as { undo: unknown };
      rest = others;
      hints = (Array.isArray(undo) ? undo : [undo]).filter((h): h is UndoHint => !!h && typeof (h as UndoHint).tool === "string" && typeof (h as UndoHint).summary === "string");
    }
    try {
      if (hints.length) this.onUndo?.(p.workId, connector, tool, hints);
      else if (!said && !t.undo && !t.creates) this.onNoUndo?.(p.workId, connector, tool, parsed);
    } catch (e) {
      this.log(`couldn't record how to undo ${connector}.${tool}: ${(e as Error).message}`);
    }
    return rest;
  }

  /**
   * A call the owner set up in config (a pipeline's notify rules). No worker grant is involved; the
   * owner's own configuration is the permission. Input is still checked.
   */
  async callAsOwner(connector: string, tool: string, input: unknown, workId?: number, pipeline?: string, stepRun?: number): Promise<unknown> {
    const t = await this.tool(connector, tool, pipeline);
    const parsed = checkInput(t, connector, input);
    return this.logged({ workId, stepRun, connector, tool, access: t.access, input: parsed }, () => this.instance(connector, pipeline).then((i) => i.call(tool, parsed, this.ctxFor(workId, "owner"))), t.repeatable);
  }

  private ctxFor(workId: number | undefined, worker: string): CallCtx {
    const origin = workId !== undefined ? this.originOf?.(workId) : undefined;
    return { workId, worker, ...(origin ? { origin } : {}) };
  }

  /** Stores an image through a connector's `uploadImage` (not a tool), logged like a write tool call. */
  async uploadImage(connector: string, repo: string, branch: string, path: string, png: Buffer): Promise<string> {
    const i = await this.instance(connector);
    if (!i.uploadImage) throw new Error(`Connector "${connector}" can't store images`);
    return this.logged({ connector, tool: "upload_image", access: "write", input: { repo, branch, path, bytes: png.length } }, () => i.uploadImage!(repo, branch, path, png));
  }

  /** Runs a tool call and tells `onCall` what went in and came out. An error says whether the step may try again (step-errors.ts). */
  private async logged<T>(c: Omit<ToolCallLog, "result" | "ok" | "error" | "ms">, run: () => Promise<T>, repeatable = false): Promise<T> {
    const started = Date.now();
    const wrote = c.access === "write" ? this.onWrite?.(c) : undefined;
    try {
      const result = await run();
      wrote?.({ result });
      this.onCall?.({ ...c, result, ok: true, ms: Date.now() - started });
      return result;
    } catch (e) {
      wrote?.({ error: e ?? new Error("failed") });
      this.onCall?.({ ...c, ok: false, error: (e as Error).message, ms: Date.now() - started });
      throw this.markError(c.connector, e, { write: c.access === "write", repeatable });
    }
  }

  /**
   * What a connection's failed call means for its step. An address nobody knows is waited for like
   * any outage, unless the connection has never worked: then it's more likely mistyped, and it
   * gets the ordinary retries.
   */
  markError(connector: string, e: unknown, call: { write: boolean; repeatable?: boolean }): unknown {
    const m = markCallError(e, call);
    if (!marksOf(m).unavailable || !nameNotFound(m) || !this.worked || this.worked(connector)) return m;
    const name = this.getConnector(connector)?.name ?? connector;
    return settleError(new Error(`${(m as Error).message}. "${name}" hasn't worked since its settings were last saved: check its address`, { cause: m }));
  }

  handle(p: Principal, connector: string): ConnectorHandle {
    const access = this.grantOf(p.worker, connector);
    if (!access) throw new GrantError(`${p.worker.name} has no grant for connector "${connector}"`);
    const c = this.getConnector(connector)!;
    return {
      id: connector,
      name: c?.name ?? connector,
      type: c?.type ?? "?",
      access,
      tools: async () => {
        const all = await (await this.instance(connector, p.pipeline)).tools();
        return access === "write" ? all : all.filter((t) => t.access === "read");
      },
      call: async <T>(tool: string, input?: unknown) => (await this.call(p, connector, tool, input)) as T,
    };
  }
}
