import { defineProvider, type ModelInfo, type Usage } from "../sdk/index.js";
import { billed, callJson } from "./http.js";
import { readTypeSafeModels, TYPESAFE_MODELS_COPY, type TypeSafeModels } from "./price-pages.js";

/**
 * TypeSafe.ai by API key: Jev models through POST /v1/systemone. Jev is a classifier, not a chat
 * model: it answers yes/no (`noul`), pick-one (`choice`) and scale (`score`) questions about a piece
 * of text. So `ask` takes only schemas whose fields are booleans, string enums or small integer
 * ranges, and `canAsk` says so, letting model routing skip it for anything else. That makes it a
 * good decision maker. Models come from GET /v1/models (its aliases); their versions and prices
 * from TypeSafe's models page, or a copy of it when it can't be read.
 */

const familyOf = (id: string) => /^(.*?)-\d/.exec(id)?.[1];

/** The listed names with the version each alias points to, then the page's versions (all priced). */
export function withTypeSafeVersions(listed: ModelInfo[], page: TypeSafeModels, from: "vendor" | "built-in"): ModelInfo[] {
  const byId = new Map(page.versions.map((v) => [v.id, v]));
  const ids = new Set(listed.map((m) => m.id));
  const out: ModelInfo[] = listed.map((m) => {
    const v = byId.get(m.id);
    if (v) return { ...m, family: familyOf(m.id), ...(v.price ? { price: v.price, priceFrom: from } : {}) };
    const to = page.aliases[m.id];
    const target = to ? byId.get(to) : undefined;
    if (!to) return m;
    return { ...m, aliasOf: to, ...(familyOf(to) ? { family: familyOf(to) } : {}), ...(target?.price ? { price: target.price, priceFrom: from } : {}) };
  });
  for (const v of page.versions) {
    if (ids.has(v.id)) continue;
    out.push({ id: v.id, ...(v.title ? { title: v.title } : {}), capabilities: ["decide"], ...(familyOf(v.id) ? { family: familyOf(v.id) } : {}), ...(v.price ? { price: v.price, priceFrom: from } : {}) });
  }
  return out;
}

/**
 * TypeSafe's account balance endpoint (GET). Unconfirmed from here: the docs weren't reachable when
 * this was written, so check it against docs.typesafe.ai/api. A wrong path just means no credit
 * indicator; it never makes the account look signed out.
 */
export const TYPESAFE_CREDIT_PATH = "/v1/account";

interface Cfg {
  baseUrl: string;
  topOffUsd?: number;
  model?: string;
}

type Question =
  | { type: "noul"; instructions: string }
  | { type: "choice"; instructions: string; criteria: Record<string, null> }
  | { type: "score"; instructions: string; criteria: string[] };

interface Plan {
  questions: Record<string, Question>;
  /** How to turn each answer back into the schema's value. */
  read: Record<string, (a: any) => { value: unknown; confidence?: number }>;
}

/** Maps a JSON schema to Jev questions, or returns null if it has a field Jev can't answer. */
export function plan(schema: any): Plan | null {
  if (schema?.type !== "object" || !schema.properties) return null;
  const entries = Object.entries(schema.properties as Record<string, any>);
  if (!entries.length) return null;
  const out: Plan = { questions: {}, read: {} };
  for (const [name, p] of entries) {
    const instructions = String(p.description ?? name.replace(/[_-]+/g, " "));
    if (p.type === "boolean") {
      out.questions[name] = { type: "noul", instructions };
      out.read[name] = (a) => ({ value: Number(a.noul) >= 0.5, confidence: Math.max(Number(a.noul), 1 - Number(a.noul)) });
    } else if (p.type === "string" && Array.isArray(p.enum) && p.enum.length >= 1 && p.enum.length <= 255) {
      out.questions[name] = { type: "choice", instructions, criteria: Object.fromEntries(p.enum.map((v: string) => [String(v), null])) };
      out.read[name] = (a) => ({ value: a.choice, confidence: a.confidence });
    } else if (p.type === "integer" && Number.isInteger(p.minimum) && Number.isInteger(p.maximum) && p.maximum >= p.minimum && p.maximum - p.minimum < 10) {
      const levels = Array.from({ length: p.maximum - p.minimum + 1 }, (_, i) => String(p.minimum + i));
      out.questions[name] = { type: "score", instructions, criteria: levels };
      out.read[name] = (a) => ({ value: Math.min(p.maximum, Math.max(p.minimum, Math.round(Number(a.score)) + p.minimum)), confidence: a.confidence });
    } else return null;
  }
  return out;
}

export default defineProvider({
  kind: "provider",
  type: "typesafe",
  title: "TypeSafe.ai",
  description: "TypeSafe.ai classifier models by API key: quick yes/no, pick-one and score decisions.",
  secrets: ["apiKey"],
  secretHelp: {
    apiKey: "Your TypeSafe API key, from console.typesafe.ai/keys. The key identifies your account; nothing else is needed.",
  },
  configSchema: (z) =>
    z.object({
      baseUrl: z
        .string()
        .url({ error: "Enter a full web address, starting with https://" })
        .default("https://api.typesafe.ai")
        .describe("The web address Night Shift sends requests to. Leave empty to use TypeSafe's own service; change it only to go through a proxy or gateway.")
        .meta({ title: "Service address" }),
      topOffUsd: z
        .number()
        .positive()
        .default(25)
        .describe("How much you usually add to your TypeSafe credit. Night Shift shows the credit left as a share of this.")
        .meta({ title: "Top-off amount (USD)" }),
      /** Used when model routing doesn't name one, e.g. an alias the vendor lists. */
      model: z
        .string()
        .optional()
        .describe("Used only by a job step that names no model (Settings → AI picks a model for each job).")
        .meta({ title: "Default model", suggest: "model" }),
    }),
  create(ctx) {
    const cfg = ctx.config as Cfg;
    const base = cfg.baseUrl.replace(/\/+$/, "");
    const api = async <T>(p: string, body?: unknown, signal?: AbortSignal) =>
      callJson<T>({
        name: ctx.name,
        url: base + p,
        key: await ctx.secret("apiKey"),
        body,
        signal,
        log: ctx.log,
        // 529: TypeSafe is overloaded for a moment; the docs say to back off and retry.
        retry: [429, 529],
        explain: (status, b) => {
          if (status === 413) return { message: "the request is over TypeSafe's 32 MiB limit" };
          if (status === 529) return { message: "TypeSafe is overloaded; try again shortly" };
          const d = b?.detail;
          if (status === 400 && JSON.stringify(d ?? "").includes("max_tokens_exceeded")) return { message: "the question and its context are longer than the model's context length" };
          if (d === undefined) return undefined;
          if (typeof d === "string") return { message: d };
          if (Array.isArray(d)) return { message: d.map((x: any) => `${(x.loc ?? []).join(".")} ${x.msg ?? ""}`.trim()).join("; ") };
          return { message: JSON.stringify(d).slice(0, 300) };
        },
      });

    /** The names its API lists (aliases), each pointing at a version from its models page, then those versions, with prices. */
    async function listModels(): Promise<ModelInfo[]> {
      const r = await api<any>("/v1/models");
      const list: any[] = Array.isArray(r) ? r : (r?.models ?? r?.data ?? []);
      const listed: ModelInfo[] = list
        .map((m) => (typeof m === "string" ? { name: m } : m))
        .filter((m) => typeof m?.name === "string" || typeof m?.id === "string")
        .map((m) => ({ id: m.name ?? m.id, description: m.description, released: m.release_date, capabilities: ["decide"] }));
      const read = await readTypeSafeModels(ctx.log);
      return withTypeSafeVersions(listed, read ?? TYPESAFE_MODELS_COPY, read ? "vendor" : "built-in");
    }

    let creditLogged = false;
    /** Credit left in dollars, or undefined if it can't be read. Never throws. */
    async function readCredit(): Promise<number | undefined> {
      try {
        const r = await callJson<any>({ name: ctx.name, url: base + TYPESAFE_CREDIT_PATH, key: await ctx.secret("apiKey"), method: "GET", log: ctx.log, timeoutMs: 20_000 });
        for (const o of [r, r?.data, r?.credits, r?.account]) {
          const v = o?.credits_remaining_usd;
          const n = typeof v === "string" ? Number(v) : v;
          if (typeof n === "number" && Number.isFinite(n)) return n;
        }
        return undefined;
      } catch (e) {
        if (!creditLogged) {
          creditLogged = true;
          ctx.log(`${ctx.name}: couldn't read the credit balance: ${(e as Error).message}`);
        }
        return undefined;
      }
    }

    return {
      listModels,
      canAsk: (s) => plan(s) !== null,

      async ask(req) {
        const p = plan(req.jsonSchema);
        if (!p) throw new Error(`${ctx.name} only answers yes/no, pick-one and small-scale questions`);
        const model = req.model ?? cfg.model;
        if (!model) throw new Error(`${ctx.name} has no model chosen; pick one on the Models page`);
        const r = await api<any>("/v1/systemone", { model, state: req.system ? `${req.system}\n\n${req.prompt}` : req.prompt, questions: p.questions }, req.signal);
        // Output tokens are free; only input is billed.
        const usage: Usage = { inputTokens: r?.usage?.input_tokens, outputTokens: r?.usage?.output_tokens, costSource: "price" };
        const value: Record<string, unknown> = {};
        const confidence: Record<string, number> = {};
        for (const name of Object.keys(p.questions)) {
          const a = r?.answers?.[name];
          if (!a) throw billed(new Error(`${ctx.name} didn't answer "${name}"`), usage, r?.model ?? model);
          const got = p.read[name]!(a);
          value[name] = got.value;
          if (typeof got.confidence === "number" && Number.isFinite(got.confidence)) confidence[name] = got.confidence;
        }
        return {
          value,
          confidence,
          model: r?.model ?? model,
          usage,
        };
      },

      async status() {
        try {
          const n = (await listModels()).length;
          const left = await readCredit();
          return { ok: true, detail: `${n} models available`, ...(left === undefined ? {} : { limits: [{ kind: "credit" as const, remainingUsd: left, state: left <= 0 ? ("limited" as const) : ("ok" as const) }] }) };
        } catch (e) {
          return { ok: false, detail: (e as Error).message };
        }
      },
    };
  },
});
