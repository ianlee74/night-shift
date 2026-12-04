import { z, type ZodType } from "zod";
import type { ProviderError, ProviderImpl, ProviderRunRequest, ProviderStatus, RunResult, SchemaFactory } from "../sdk/index.js";
import type { ProviderConfig } from "./config.js";
import { secretName, type Secrets } from "./gateway.js";
import type { Registry } from "./modules.js";
import type { Store } from "./store.js";

/**
 * The only path to an AI. Picks the provider instance (the worker's, else the default), checks
 * structured answers against the module's schema, and records every call's tokens, cost and time.
 * Model routing by task kind and failover arrive in milestone 7b.
 *
 * When a provider reports a usage limit, the provider instance is paused (persisted) until the
 * reset time, and calls fail fast until then. A sign-in problem holds calls until a status check
 * passes again.
 */

const LIMIT_FALLBACK_MS = 30 * 60_000;
const STATUS_EVERY_MS = 5 * 60_000;

export class ProviderBlocked extends Error {
  constructor(
    message: string,
    readonly code: "usage_limit" | "signed_out",
    readonly until: number,
  ) {
    super(message);
  }
}

export interface CallMeta {
  pipeline?: string;
  worker?: string;
  stage?: string;
  workId?: number;
  task?: string;
}

export class AiGateway {
  private live = new Map<string, Promise<ProviderImpl>>();
  /** Sign-in problems found by a status check or a call, by provider id. */
  readonly problems = new Map<string, { at: number; text: string }>();
  private checked = new Map<string, number>();
  private checking = new Set<string>();

  constructor(
    private readonly registry: Registry,
    private readonly store: Store,
    private readonly secrets: Secrets,
    private readonly log: (m: string) => void,
    private readonly clock: () => number,
  ) {}

  /** The provider instance a worker uses: its own, else the default. */
  providerFor(preferred?: string): string | undefined {
    try {
      return this.pick(preferred).id;
    } catch {
      return undefined;
    }
  }

  pausedUntil(id: string): number | null {
    const until = this.store.setting<number | null>(`provider.paused.${id}`, null);
    return until && until > this.clock() ? until : null;
  }

  clearPause(id: string) {
    this.store.setSetting(`provider.paused.${id}`, null);
  }

  /** Why calls to this provider are held right now, if they are. */
  blocked(id: string | undefined): ProviderBlocked | null {
    if (!id) return null;
    const until = this.pausedUntil(id);
    const name = this.store.getConfig("provider", id)?.name ?? id;
    if (until) return new ProviderBlocked(`${name} hit its usage limit; waiting until ${new Date(until).toLocaleString()}.`, "usage_limit", until);
    const p = this.problems.get(id);
    if (p) return new ProviderBlocked(`${name}: ${p.text}`, "signed_out", this.clock() + STATUS_EVERY_MS);
    return null;
  }

  private noteError(id: string, e: unknown) {
    const pe = e as Partial<ProviderError>;
    if (pe?.code === "usage_limit") {
      const t = pe.resetsAt ? Date.parse(pe.resetsAt) : NaN;
      const until = Number.isFinite(t) && t > this.clock() ? t : this.clock() + LIMIT_FALLBACK_MS;
      this.store.setSetting(`provider.paused.${id}`, until);
      this.log(`provider ${id} paused until ${new Date(until).toISOString()}: ${pe.message}`);
    } else if (pe?.code === "signed_out") {
      this.problems.set(id, { at: this.clock(), text: pe.message ?? "not signed in" });
      this.checked.set(id, this.clock());
    }
  }

  /** Checks each provider's sign-in every few minutes (or now, with `force`). */
  async checkStatus(force = false, only?: string): Promise<Record<string, ProviderStatus>> {
    const out: Record<string, ProviderStatus> = {};
    for (const p of this.store.listConfig("provider")) {
      if (only && p.id !== only) continue;
      if (!force && (this.checking.has(p.id) || this.clock() - (this.checked.get(p.id) ?? 0) < STATUS_EVERY_MS)) continue;
      this.checking.add(p.id);
      this.checked.set(p.id, this.clock());
      try {
        const impl = await this.instance(p);
        const st: ProviderStatus = impl.status ? await impl.status() : { ok: true };
        out[p.id] = st;
        if (st.ok) this.problems.delete(p.id);
        else this.problems.set(p.id, { at: this.clock(), text: st.detail ?? "not available" });
      } catch (e) {
        out[p.id] = { ok: false, detail: (e as Error).message };
        this.problems.set(p.id, { at: this.clock(), text: (e as Error).message });
      } finally {
        this.checking.delete(p.id);
      }
      const paused = this.pausedUntil(p.id);
      if (paused) out[p.id] = { ...out[p.id]!, pausedUntil: new Date(paused).toISOString() };
    }
    return out;
  }

  private pick(preferred?: string): ProviderConfig {
    const all = this.store.listConfig("provider");
    if (preferred) {
      const p = all.find((x) => x.id === preferred);
      if (!p) throw new Error(`No AI provider "${preferred}"`);
      return p;
    }
    const p = all.find((x) => x.isDefault) ?? (all.length === 1 ? all[0] : undefined);
    if (!p) throw new Error(all.length ? "No default AI provider is set" : "No AI provider is set up");
    return p;
  }

  private instance(p: ProviderConfig): Promise<ProviderImpl> {
    let i = this.live.get(p.id);
    if (!i) {
      const mod = this.registry.providers.get(p.type);
      if (!mod) throw new Error(`Provider type "${p.type}" isn't installed`);
      i = Promise.resolve(
        mod.create({
          id: p.id,
          name: p.name,
          config: mod.configSchema ? mod.configSchema(z).parse(p.config) : p.config,
          secret: (n) => this.secrets.get(secretName("provider", p.id, n)),
          log: (m) => this.log(`[${p.id}] ${m}`),
          z,
        }),
      );
      this.live.set(p.id, i);
      i.catch(() => this.live.delete(p.id));
    }
    return i;
  }

  reset(id: string) {
    this.live.delete(id);
    this.problems.delete(id);
    this.checked.delete(id);
  }

  async ask<T>(provider: string | undefined, o: { prompt: string; schema: SchemaFactory | ZodType; system?: string }, meta: CallMeta): Promise<T> {
    const cfg = this.pick(provider);
    const held = this.blocked(cfg.id);
    if (held) throw held;
    const schema: ZodType = typeof o.schema === "function" ? (o.schema as SchemaFactory)(z) : o.schema;
    const started = this.clock();
    try {
      const r = await (await this.instance(cfg)).ask({ prompt: o.prompt, system: o.system, jsonSchema: z.toJSONSchema(schema) });
      const parsed = schema.safeParse(r.value);
      this.store.recordAi({ kind: "ask", provider: cfg.id, model: r.model, ...meta, sessionId: r.sessionId, usage: r.usage, durationMs: this.clock() - started, ok: parsed.success, error: parsed.success ? undefined : "answer didn't match the schema" });
      if (!parsed.success) throw new Error(`The AI's answer didn't match the expected shape: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
      return parsed.data as T;
    } catch (e) {
      this.noteError(cfg.id, e);
      if (!(e as Error).message.startsWith("The AI's answer")) this.store.recordAi({ kind: "ask", provider: cfg.id, ...meta, durationMs: this.clock() - started, ok: false, error: (e as Error).message });
      throw e;
    }
  }

  async run(provider: string | undefined, req: ProviderRunRequest, meta: CallMeta): Promise<RunResult> {
    const cfg = this.pick(provider);
    const held = this.blocked(cfg.id);
    if (held) throw held;
    const inst = await this.instance(cfg);
    if (!inst.run) throw new Error(`Provider "${cfg.name}" can't do agent runs`);
    const started = this.clock();
    try {
      const r = await inst.run(req);
      this.store.recordAi({ kind: "run", provider: cfg.id, model: r.model, ...meta, sessionId: r.sessionId, usage: r.usage, durationMs: this.clock() - started, ok: true });
      return r;
    } catch (e) {
      this.noteError(cfg.id, e);
      this.store.recordAi({ kind: "run", provider: cfg.id, ...meta, sessionId: req.sessionId, durationMs: this.clock() - started, ok: false, error: (e as Error).message });
      throw e;
    }
  }
}
