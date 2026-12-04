import { z, type ZodType } from "zod";
import type { ProviderImpl, RunRequest, RunResult, SchemaFactory } from "../sdk/index.js";
import type { ProviderConfig } from "./config.js";
import { secretName, type Secrets } from "./gateway.js";
import type { Registry } from "./modules.js";
import type { Store } from "./store.js";

/**
 * The only path to an AI. Picks the provider instance (the worker's, else the default), checks
 * structured answers against the module's schema, and records every call's tokens, cost and time.
 * Model routing by task kind and failover arrive with the providers (milestones 3 and 7b).
 */

export interface CallMeta {
  pipeline?: string;
  worker?: string;
  stage?: string;
  workId?: number;
  task?: string;
}

export class AiGateway {
  private live = new Map<string, Promise<ProviderImpl>>();

  constructor(
    private readonly registry: Registry,
    private readonly store: Store,
    private readonly secrets: Secrets,
    private readonly log: (m: string) => void,
    private readonly clock: () => number,
  ) {}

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
  }

  async ask<T>(provider: string | undefined, o: { prompt: string; schema: SchemaFactory | ZodType; system?: string }, meta: CallMeta): Promise<T> {
    const cfg = this.pick(provider);
    const schema: ZodType = typeof o.schema === "function" ? (o.schema as SchemaFactory)(z) : o.schema;
    const started = this.clock();
    try {
      const r = await (await this.instance(cfg)).ask({ prompt: o.prompt, system: o.system, jsonSchema: z.toJSONSchema(schema) });
      const parsed = schema.safeParse(r.value);
      this.store.recordAi({ kind: "ask", provider: cfg.id, model: r.model, ...meta, sessionId: r.sessionId, usage: r.usage, durationMs: this.clock() - started, ok: parsed.success, error: parsed.success ? undefined : "answer didn't match the schema" });
      if (!parsed.success) throw new Error(`The AI's answer didn't match the expected shape: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
      return parsed.data as T;
    } catch (e) {
      if (!(e as Error).message.startsWith("The AI's answer")) this.store.recordAi({ kind: "ask", provider: cfg.id, ...meta, durationMs: this.clock() - started, ok: false, error: (e as Error).message });
      throw e;
    }
  }

  async run(provider: string | undefined, req: RunRequest, meta: CallMeta): Promise<RunResult> {
    const cfg = this.pick(provider);
    const inst = await this.instance(cfg);
    if (!inst.run) throw new Error(`Provider "${cfg.name}" can't do agent runs`);
    const started = this.clock();
    try {
      const r = await inst.run(req);
      this.store.recordAi({ kind: "run", provider: cfg.id, model: r.model, ...meta, sessionId: r.sessionId, usage: r.usage, durationMs: this.clock() - started, ok: true });
      return r;
    } catch (e) {
      this.store.recordAi({ kind: "run", provider: cfg.id, ...meta, durationMs: this.clock() - started, ok: false, error: (e as Error).message });
      throw e;
    }
  }
}
