/**
 * How a settings form draws a module's JSON Schema. Kept apart from React so a test can check that
 * every built-in module's settings get real fields (never a box of JSON) and plain-language help.
 */

export type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  additionalProperties?: boolean | JsonSchema;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  description?: string;
  title?: string;
  /** Labels for enum values, from the module's `.meta({ options })`. */
  options?: Record<string, string>;
  /** Values the form offers while typing, from `.meta({ suggest })`: "model" (the configured providers' models; in a provider's own settings, a dropdown of only that provider's listed models, locked until the provider is saved), "kind" (kinds of work and results in use), "adoWorkItemType" (the work item types of an Azure DevOps organization's projects, as a dropdown) or "slackChannel" (the channels a Slack connector's bot can see, offered by name and saved by ID). Free text is still allowed. */
  suggest?: string;
  /** From `.meta({ widget })`: a field drawn by its own editor instead of a plain input, e.g. "code-search" (the trigger search designer of GitHub and Azure DevOps; "github-search" is still read). */
  widget?: string;
  /**
   * From `.meta({ showWhen })`: the field is shown only while other settings have these values,
   * e.g. `{ token: "app" }` or `{ token: ["secret", "app"] }`. A setting not set counts as its default.
   */
  showWhen?: ShowWhen;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  minimum?: number;
  maximum?: number;
};

/** Settings and the value (or values) they must have for something to apply. */
export type ShowWhen = Record<string, unknown>;

/**
 * Whether a field or secret applies with these settings (see `showWhen`). A setting not set counts
 * as its default in `schema`.
 */
export function applies(when: ShowWhen | undefined, config: unknown, schema?: JsonSchema | null): boolean {
  if (!when) return true;
  const obj = (config && typeof config === "object" ? config : {}) as Record<string, unknown>;
  const props = schema ? (unwrap(schema).properties ?? {}) : {};
  return Object.entries(when).every(([k, want]) => {
    const p = props[k];
    const cur = obj[k] ?? (p ? unwrap(p).default : undefined);
    return Array.isArray(want) ? want.includes(cur) : cur === want;
  });
}

export type Widget =
  | "select" // one of a few values
  | "checks" // several of a few values
  | "toggle"
  | "text"
  | "longtext"
  | "number"
  | "list" // a list of words or numbers, one box each
  | "rows" // a list of things that each have their own fields
  | "group" // a set of fields
  | "pairs" // names with values
  | "json"; // nothing else fits (third-party modules only)

const isNull = (s: JsonSchema) => s.type === "null" || (s.const === null && !s.type);

/** Drops "or nothing" from a schema: `string | null` is drawn as a string, left empty when unset. */
export function unwrap(s: JsonSchema): JsonSchema {
  if (Array.isArray(s.type)) {
    const ts = s.type.filter((t) => t !== "null");
    if (ts.length === 1) return { ...s, type: ts[0] };
  }
  const alts = s.anyOf ?? s.oneOf;
  if (alts) {
    const rest = alts.filter((x) => !isNull(x));
    if (rest.length === 1 && rest.length < alts.length) {
      const { anyOf: _a, oneOf: _o, ...outer } = s;
      return unwrap({ ...rest[0], ...outer });
    }
  }
  return s;
}

const typeOf = (s: JsonSchema) => (Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type);

/** The values to choose from, with their labels, or null when the field isn't a choice. */
export function choicesOf(raw: JsonSchema): { value: unknown; label: string }[] | null {
  const s = unwrap(raw);
  const values = s.enum ?? (s.anyOf?.length && s.anyOf.every((x) => x.const !== undefined) ? s.anyOf.map((x) => x.const) : undefined);
  if (!values) return null;
  const labelOfConst = (v: unknown) => s.anyOf?.find((x) => x.const === v)?.title;
  return values.filter((v) => v !== null).map((v) => ({ value: v, label: s.options?.[String(v)] ?? labelOfConst(v) ?? String(v) }));
}

const LONG = /prompt|instruction|template|body|text|description|notes|steps/i;

export function widgetOf(name: string, raw: JsonSchema): Widget {
  const s = unwrap(raw);
  if (choicesOf(s)) return "select";
  const t = typeOf(s);
  if (t === "boolean") return "toggle";
  if (t === "string") return LONG.test(name) ? "longtext" : "text";
  if (t === "number" || t === "integer") return "number";
  if (t === "array" && s.items) {
    const it = unwrap(s.items);
    if (choicesOf(it)) return "checks";
    const itype = typeOf(it);
    if (itype === "string" || itype === "number" || itype === "integer") return "list";
    if (itype === "object" && it.properties) return "rows";
    return "json";
  }
  if (t === "object" || (!t && s.properties)) {
    if (s.properties && Object.keys(s.properties).length) return "group";
    const ap = s.additionalProperties;
    if (ap && typeof ap === "object") {
      const vt = typeOf(unwrap(ap));
      // Any value (no type given) is drawn as text pairs too: a name and what to send for it.
      if (!vt || vt === "string" || vt === "number" || vt === "integer" || vt === "boolean") return "pairs";
      return "json";
    }
    if (s.properties) return "group";
  }
  return "json";
}

/** "needs_triage" → "Needs triage", "apiBase" → "Api base": the label when a module gives no title. */
export const words = (k: string) =>
  k
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase());

export const labelOf = (name: string, s: JsonSchema) => s.title ?? unwrap(s).title ?? words(name);

/** Visits every field a form would draw, at every depth, with the widget it gets. */
export function walkFields(schema: JsonSchema, visit: (path: string, s: JsonSchema, w: Widget) => void, path = "") {
  const s = unwrap(schema);
  for (const [k, raw] of Object.entries(s.properties ?? {})) {
    const p = path ? `${path}.${k}` : k;
    const w = widgetOf(k, raw);
    visit(p, raw, w);
    const f = unwrap(raw);
    if (w === "group") walkFields(f, visit, p);
    if (w === "rows" && f.items) walkFields(f.items, visit, `${p}[]`);
  }
}
