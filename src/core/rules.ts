/**
 * Rules and templates for pipeline graphs.
 *
 * A **rule** is a small expression a rule triage, a monitor or an action's outputs test, e.g.
 * `severity in ['high', 'critical'] and visits('implement') < 3`. Rules come from pipeline files
 * people share, so they're parsed here and never run as code: no `eval`, no `Function`.
 *
 * - Values: numbers, 'strings' or "strings", true, false, null, [lists].
 * - Names read the item's fields: `severity`, `pr.state` (dots go into objects), `labels[0]`.
 * - Operators: `== != < <= > >=`, `in`, `not in`, `contains`, `startsWith`, `endsWith`,
 *   `matches` (a regular expression), `and or not`, `+ -` on numbers, and ( ).
 * - Functions: `visits('step')`, `len(x)`, `lower(x)`, `upper(x)`, `exists(x)`, `now()` (ms),
 *   `age(x)` (ms since a date or timestamp), `days(n)`, `hours(n)`, `minutes(n)` (as ms).
 *
 * A **template** fills `{{field}}` (or `{{field.sub}}`) in text from the item's fields. Single braces
 * are plain text; `\{{` writes a literal `{{`.
 */

import vm from "node:vm";

export type Value = unknown;

export interface RuleEnv {
  /** Reads a field by its path (`pr.state` → ["pr", "state"]). */
  get(path: string[]): Value;
  /** How many times a step ran for this item. */
  visits(step: string): number;
  now(): number;
}

type Node =
  | { t: "lit"; v: Value }
  | { t: "list"; items: Node[] }
  | { t: "name"; path: (string | number)[] }
  | { t: "call"; fn: string; args: Node[] }
  | { t: "not"; x: Node }
  | { t: "neg"; x: Node }
  | { t: "bin"; op: string; a: Node; b: Node };

interface Tok {
  k: "num" | "str" | "id" | "op" | "end";
  v: string;
  at: number;
}

/** The longest a pattern may run on one text. Texts come from strangers, and some patterns take years on the wrong one. */
const PATTERN_MS = 100;
const sandbox = vm.createContext(Object.create(null));
const tryPattern = new vm.Script("new RegExp(pattern, 'i').test(text)");
/** Whether `text` matches the pattern (a RegExp runs on the app's own thread, so it is stopped when it takes too long). */
function matchesWithin(pattern: string, text: string): boolean {
  Object.assign(sandbox, { pattern, text });
  return tryPattern.runInContext(sandbox, { timeout: PATTERN_MS }) as boolean;
}

export class RuleError extends Error {
  /** The rule reads the same next time: a retry can't help. */
  readonly retry = false;
}

const OPS = ["==", "!=", "<=", ">=", "<", ">", "(", ")", "[", "]", ",", ".", "+", "-"];

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(c)) {
      const m = /^[0-9]+(\.[0-9]+)?/.exec(src.slice(i))!;
      out.push({ k: "num", v: m[0], at: i });
      i += m[0].length;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      let s = "";
      while (j < src.length && src[j] !== c) {
        if (src[j] === "\\" && j + 1 < src.length) {
          s += src[j + 1];
          j += 2;
        } else s += src[j++];
      }
      if (j >= src.length) throw new RuleError(`Unclosed text starting at ${i + 1}`);
      out.push({ k: "str", v: s, at: i });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))![0];
      out.push({ k: "id", v: word, at: i });
      i += word.length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (op) {
      out.push({ k: "op", v: op, at: i });
      i += op.length;
      continue;
    }
    if (c === "=") throw new RuleError(`Use == to compare (at ${i + 1})`);
    throw new RuleError(`Unexpected "${c}" at ${i + 1}`);
  }
  out.push({ k: "end", v: "", at: src.length });
  return out;
}

const WORD_OPS = new Set(["and", "or", "not", "in", "contains", "startsWith", "endsWith", "matches"]);
const FUNCS = new Set(["visits", "len", "lower", "upper", "exists", "now", "age", "days", "hours", "minutes"]);

class Parser {
  private i = 0;
  constructor(private readonly toks: Tok[]) {}
  private peek(o = 0) {
    return this.toks[this.i + o]!;
  }
  private next() {
    return this.toks[this.i++]!;
  }
  private isOp(v: string) {
    const t = this.peek();
    return t.k === "op" && t.v === v;
  }
  private isWord(v: string) {
    const t = this.peek();
    return t.k === "id" && t.v === v;
  }
  private expect(v: string) {
    if (!this.isOp(v)) throw new RuleError(`Expected "${v}" at ${this.peek().at + 1}`);
    this.next();
  }
  parse(): Node {
    const n = this.or();
    if (this.peek().k !== "end") throw new RuleError(`Unexpected "${this.peek().v}" at ${this.peek().at + 1}`);
    return n;
  }
  private or(): Node {
    let a = this.and();
    while (this.isWord("or")) {
      this.next();
      a = { t: "bin", op: "or", a, b: this.and() };
    }
    return a;
  }
  private and(): Node {
    let a = this.not();
    while (this.isWord("and")) {
      this.next();
      a = { t: "bin", op: "and", a, b: this.not() };
    }
    return a;
  }
  private not(): Node {
    if (this.isWord("not") && !(this.peek(1).k === "id" && this.peek(1).v === "in")) {
      this.next();
      return { t: "not", x: this.not() };
    }
    return this.cmp();
  }
  private cmp(): Node {
    const a = this.sum();
    const t = this.peek();
    if (t.k === "op" && ["==", "!=", "<", "<=", ">", ">="].includes(t.v)) {
      this.next();
      return { t: "bin", op: t.v, a, b: this.sum() };
    }
    if (t.k === "id" && (t.v === "in" || t.v === "contains" || t.v === "startsWith" || t.v === "endsWith" || t.v === "matches")) {
      this.next();
      return { t: "bin", op: t.v, a, b: this.sum() };
    }
    if (t.k === "id" && t.v === "not" && this.peek(1).k === "id" && this.peek(1).v === "in") {
      this.next();
      this.next();
      return { t: "not", x: { t: "bin", op: "in", a, b: this.sum() } };
    }
    return a;
  }
  private sum(): Node {
    let a = this.unary();
    while (this.isOp("+") || this.isOp("-")) {
      const op = this.next().v;
      a = { t: "bin", op, a, b: this.unary() };
    }
    return a;
  }
  private unary(): Node {
    if (this.isOp("-")) {
      this.next();
      return { t: "neg", x: this.unary() };
    }
    return this.atom();
  }
  private atom(): Node {
    const t = this.next();
    if (t.k === "num") return { t: "lit", v: Number(t.v) };
    if (t.k === "str") return { t: "lit", v: t.v };
    if (t.k === "op" && t.v === "(") {
      const n = this.or();
      this.expect(")");
      return n;
    }
    if (t.k === "op" && t.v === "[") {
      const items: Node[] = [];
      if (!this.isOp("]")) {
        do items.push(this.or());
        while (this.isOp(",") && this.next());
      }
      this.expect("]");
      return { t: "list", items };
    }
    if (t.k === "id") {
      if (t.v === "true") return { t: "lit", v: true };
      if (t.v === "false") return { t: "lit", v: false };
      if (t.v === "null") return { t: "lit", v: null };
      if (WORD_OPS.has(t.v)) throw new RuleError(`"${t.v}" needs something before it (at ${t.at + 1})`);
      if (this.isOp("(")) {
        if (!FUNCS.has(t.v)) throw new RuleError(`Unknown function ${t.v}() (at ${t.at + 1})`);
        this.next();
        const args: Node[] = [];
        if (!this.isOp(")")) {
          do args.push(this.or());
          while (this.isOp(",") && this.next());
        }
        this.expect(")");
        return { t: "call", fn: t.v, args };
      }
      const path: (string | number)[] = [t.v];
      for (;;) {
        if (this.isOp(".")) {
          this.next();
          const n = this.next();
          if (n.k !== "id") throw new RuleError(`Expected a name after "." at ${n.at + 1}`);
          path.push(n.v);
        } else if (this.isOp("[")) {
          this.next();
          const n = this.next();
          if (n.k !== "num" && n.k !== "str") throw new RuleError(`Expected a number or 'text' in [ ] at ${n.at + 1}`);
          path.push(n.k === "num" ? Number(n.v) : n.v);
          this.expect("]");
        } else break;
      }
      return { t: "name", path };
    }
    throw new RuleError(t.k === "end" ? "The rule ends too soon" : `Unexpected "${t.v}" at ${t.at + 1}`);
  }
}

const cache = new Map<string, Node>();

/** Parses a rule; throws a RuleError that says what's wrong and where. */
export function parseRule(src: string): Node {
  const hit = cache.get(src);
  if (hit) return hit;
  if (!src.trim()) throw new RuleError("The rule is empty");
  const n = new Parser(lex(src)).parse();
  if (cache.size > 2000) cache.clear();
  cache.set(src, n);
  return n;
}

/** Field names a rule reads (top level), and the steps it counts visits of. */
export function ruleRefs(src: string): { fields: string[]; visits: string[] } {
  const fields = new Set<string>();
  const visits = new Set<string>();
  const walk = (n: Node) => {
    switch (n.t) {
      case "name":
        fields.add(String(n.path[0]));
        break;
      case "list":
        n.items.forEach(walk);
        break;
      case "call":
        if (n.fn === "visits" && n.args[0]?.t === "lit" && typeof n.args[0].v === "string") visits.add(n.args[0].v);
        // exists(x) may name a field nothing writes on some paths; that's its point.
        if (n.fn !== "exists") n.args.forEach(walk);
        break;
      case "not":
      case "neg":
        walk(n.x);
        break;
      case "bin":
        walk(n.a);
        walk(n.b);
        break;
    }
  };
  walk(parseRule(src));
  return { fields: [...fields], visits: [...visits] };
}

const num = (v: Value): number => {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) return Number(v);
  if (typeof v === "boolean") return v ? 1 : 0;
  return NaN;
};
const time = (v: Value): number => {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const t = Date.parse(v);
    return Number.isNaN(t) ? num(v) : t;
  }
  return NaN;
};

function eq(a: Value, b: Value): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  if (typeof a === "number" || typeof b === "number") return num(a) === num(b);
  if (typeof a === "object" || typeof b === "object") return JSON.stringify(a) === JSON.stringify(b);
  return String(a) === String(b);
}

const truthy = (v: Value) => !(v === false || v === null || v === undefined || v === 0 || v === "" || (Array.isArray(v) && v.length === 0));

function evalNode(n: Node, env: RuleEnv): Value {
  switch (n.t) {
    case "lit":
      return n.v;
    case "list":
      return n.items.map((x) => evalNode(x, env));
    case "name": {
      const head = env.get([String(n.path[0])]);
      let v: Value = head;
      for (const k of n.path.slice(1)) {
        if (v == null || typeof v !== "object") return undefined;
        v = (v as Record<string | number, Value>)[k as string];
      }
      return v;
    }
    case "not":
      return !truthy(evalNode(n.x, env));
    case "neg":
      return -num(evalNode(n.x, env));
    case "call": {
      const a = n.args.map((x) => evalNode(x, env));
      switch (n.fn) {
        case "visits":
          return env.visits(String(a[0] ?? ""));
        case "len":
          return Array.isArray(a[0]) ? a[0].length : typeof a[0] === "string" ? a[0].length : a[0] && typeof a[0] === "object" ? Object.keys(a[0]).length : 0;
        case "lower":
          return String(a[0] ?? "").toLowerCase();
        case "upper":
          return String(a[0] ?? "").toUpperCase();
        case "exists":
          return a[0] !== undefined && a[0] !== null;
        case "now":
          return env.now();
        case "age":
          return env.now() - time(a[0]);
        case "days":
          return num(a[0]) * 86_400_000;
        case "hours":
          return num(a[0]) * 3_600_000;
        case "minutes":
          return num(a[0]) * 60_000;
      }
      return undefined;
    }
    case "bin": {
      if (n.op === "and") return truthy(evalNode(n.a, env)) && truthy(evalNode(n.b, env));
      if (n.op === "or") return truthy(evalNode(n.a, env)) || truthy(evalNode(n.b, env));
      const a = evalNode(n.a, env);
      const b = evalNode(n.b, env);
      switch (n.op) {
        case "==":
          return eq(a, b);
        case "!=":
          return !eq(a, b);
        case "<":
        case "<=":
        case ">":
        case ">=": {
          const both = typeof a === "string" && typeof b === "string" && (Number.isNaN(Number(a)) || Number.isNaN(Number(b)));
          const x = both ? a : num(a);
          const y = both ? b : num(b);
          if (!both && (Number.isNaN(x) || Number.isNaN(y))) return false;
          return n.op === "<" ? x < y : n.op === "<=" ? x <= y : n.op === ">" ? x > y : x >= y;
        }
        case "+":
          return num(a) + num(b);
        case "-":
          return num(a) - num(b);
        case "in":
          if (Array.isArray(b)) return b.some((x) => eq(a, x));
          if (typeof b === "string") return b.includes(String(a ?? ""));
          if (b && typeof b === "object") return Object.hasOwn(b, String(a));
          return false;
        case "contains":
          if (Array.isArray(a)) return a.some((x) => eq(x, b));
          return typeof a === "string" ? a.toLowerCase().includes(String(b ?? "").toLowerCase()) : false;
        case "startsWith":
          return typeof a === "string" && a.startsWith(String(b ?? ""));
        case "endsWith":
          return typeof a === "string" && a.endsWith(String(b ?? ""));
        case "matches":
          try {
            return typeof a === "string" && matchesWithin(String(b), a);
          } catch (e) {
            if ((e as { code?: string }).code === "ERR_SCRIPT_EXECUTION_TIMEOUT") throw new RuleError(`"${String(b)}" took too long on this text, so it was stopped. Make the pattern simpler: a repeat inside a repeat, like (a+)+, is the usual cause`);
            throw new RuleError(`"${String(b)}" isn't a valid pattern`);
          }
      }
    }
  }
  return undefined;
}

/** Runs a rule and says whether it holds. */
export function testRule(src: string, env: RuleEnv): boolean {
  return truthy(evalNode(parseRule(src), env));
}

/** Runs a rule and returns its value (for `save` paths and the editor's preview). */
export function evalRule(src: string, env: RuleEnv): Value {
  return evalNode(parseRule(src), env);
}

/** An env over a plain object of fields. */
export function envOf(fields: Record<string, unknown>, visits: Record<string, number> = {}, now: () => number = Date.now): RuleEnv {
  return { get: (p) => fields[p[0]!], visits: (s) => visits[s] ?? 0, now };
}

// ───────────────────────── templates ─────────────────────────

/**
 * `{{field}}` (spaces inside allowed) is a placeholder; `\{{` is a literal `{{`, and `\\{{field}}` a
 * backslash then the field (as in Handlebars). Single braces are always plain text, so code and JSON
 * in a prompt need no escaping.
 */
const NAME_SRC = "[A-Za-z_][A-Za-z0-9_]*(?:\\.[A-Za-z0-9_]+)*";
const TPL = new RegExp(`\\\\\\\\(?=\\{\\{)|\\\\\\{\\{|\\{\\{\\s*(${NAME_SRC})\\s*\\}\\}`, "g");
const WHOLE = new RegExp(`^\\{\\{\\s*(${NAME_SRC})\\s*\\}\\}$`);

/** The field names a template reads (top level). */
export function templateRefs(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(TPL)) if (m[1]) out.add(m[1].split(".")[0]!);
  return [...out];
}

const show = (v: unknown): string => (v === undefined || v === null ? "" : typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Fills `{{field}}` in text. A missing field becomes empty text. */
export function fillTemplate(text: string, get: (path: string[]) => unknown): string {
  return text.replace(TPL, (m, name: string | undefined) => (name !== undefined ? show(get(name.split("."))) : m === "\\{{" ? "{{" : "\\"));
}

/**
 * Fills templates through a JSON value (an action's input): every string is filled. A string that
 * is exactly one `{{field}}` takes the field's value as it is (a number stays a number, a list a list).
 */
export function fillValue(v: unknown, get: (path: string[]) => unknown): unknown {
  if (typeof v === "string") {
    const whole = WHOLE.exec(v);
    if (whole) return get(whole[1]!.split("."));
    return fillTemplate(v, get);
  }
  if (Array.isArray(v)) return v.map((x) => fillValue(x, get));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillValue(x, get)]));
  return v;
}

/** Single-brace `{field}` in text: the old placeholder form, now plain text (for a "did you mean" warning). */
export function singleBraceRefs(text: string): string[] {
  const out = new Set<string>();
  const re = new RegExp(`(?<![{\\\\])\\{(${NAME_SRC})\\}(?!\\})`, "g");
  for (const m of text.matchAll(re)) out.add(m[1]!.split(".")[0]!);
  return [...out];
}

/** Fields written `\{{field}}`: an escaped `{{`, so plain text (for a warning; `\\{{field}}` fills it after a backslash). */
export function escapedRefs(text: string): string[] {
  const out = new Set<string>();
  const re = new RegExp(`(?<!\\\\)\\\\\\{\\{\\s*(${NAME_SRC})\\s*\\}\\}`, "g");
  for (const m of text.matchAll(re)) out.add(m[1]!.split(".")[0]!);
  return [...out];
}

/** Every string in a JSON value. */
export function stringsIn(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap(stringsIn);
  if (v && typeof v === "object") return Object.values(v).flatMap(stringsIn);
  return [];
}

/**
 * Rewrites a template from the old single-brace form (`{field}`, with `{{`/`}}` for literal braces)
 * to `{{field}}`, so it fills the same. Text that now reads as `{{` gets the `\{{` escape, and a
 * backslash just before a field is doubled.
 */
export function upgradeTemplate(text: string): string {
  const OLD = new RegExp(`\\{\\{|\\}\\}|\\{(${NAME_SRC})\\}`, "g");
  let out = "";
  let lit = "";
  let last = 0;
  const flush = () => {
    out += lit.replace(/\{\{/g, "\\{{");
    lit = "";
  };
  for (const m of text.matchAll(OLD)) {
    lit += text.slice(last, m.index);
    last = m.index! + m[0].length;
    if (m[1] === undefined) lit += m[0][0];
    else {
      if (lit.endsWith("\\")) lit += "\\";
      flush();
      out += `{{${m[1]}}}`;
    }
  }
  lit += text.slice(last);
  flush();
  return out;
}

/** `upgradeTemplate` through every string of a JSON value. */
export function upgradeValue<T>(v: T): T {
  if (typeof v === "string") return upgradeTemplate(v) as T;
  if (Array.isArray(v)) return v.map((x) => upgradeValue(x)) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, upgradeValue(x)])) as T;
  return v;
}

/** Every template field a JSON value reads. */
export function valueRefs(v: unknown): string[] {
  const out = new Set<string>();
  const walk = (x: unknown) => {
    if (typeof x === "string") templateRefs(x).forEach((r) => out.add(r));
    else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === "object") Object.values(x).forEach(walk);
  };
  walk(v);
  return [...out];
}

/** Reads a dotted path (`items.0.number`) out of a value. */
export function pick(v: unknown, path: string): unknown {
  if (!path) return v;
  let cur: unknown = v;
  for (const k of path.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}
