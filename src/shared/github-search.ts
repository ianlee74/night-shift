/**
 * GitHub search queries, as a trigger keeps them: a GitHub issue search string. Used by the
 * GitHub connector when it checks a trigger, and by the search designer in the app, which reads a
 * query into a `Search` and writes it back (`parseSearch` / `writeSearch`), and says it in words
 * (`sentence`). One table, `CONDITIONS`, drives all of them and the designer's add menu.
 *
 * Night Shift adds a little to GitHub's syntax, all turned into GitHub's before the query is sent:
 * - `@today` is the day of the check and `@today-14d` (d days, w weeks) counts back from it, e.g.
 *   `updated:>=@today-14d`. They become dates (YYYY-MM-DD, UTC) each time the trigger checks.
 * - `type:any` takes issues and pull requests, and `state:any` open and closed ones. Without them
 *   (and without GitHub's own `is:issue`, `is:pr`, `is:open`…) a trigger takes open issues.
 */

// ───────────── what the connector sends ─────────────

const QUALIFIER = /(^|\s)-?([a-z-]+):("[^"]*"|\S+)/gi;

/** The qualifiers in a query, lower-cased names, with a leading - kept as `neg`. */
export function qualifiers(q: string): { name: string; value: string; neg: boolean }[] {
  const out: { name: string; value: string; neg: boolean }[] = [];
  for (const m of q.matchAll(QUALIFIER)) {
    const raw = m[0].trim();
    out.push({ name: m[2]!.toLowerCase(), value: m[3]!.replace(/^"|"$/g, ""), neg: raw.startsWith("-") });
  }
  return out;
}

/** Whether the query says where to look (repo:, org: or user:). */
export function scopeOf(q: string): boolean {
  return qualifiers(q).some((x) => !x.neg && (x.name === "repo" || x.name === "org" || x.name === "user"));
}

/** The repos a query names with repo: (lower-cased). */
export function reposIn(q: string): string[] {
  return qualifiers(q)
    .filter((x) => !x.neg && x.name === "repo")
    .map((x) => x.value.toLowerCase());
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/** Turns @today and @today-Nd / @today-Nw into dates. */
export function expandDates(q: string, now: Date = new Date()): string {
  return q.replace(/@today(?:-(\d{1,4})([dw]))?/g, (_, n: string | undefined, unit: string | undefined) => {
    const back = n ? Number(n) * (unit === "w" ? 7 : 1) : 0;
    return day(new Date(now.getTime() - back * 86_400_000));
  });
}

/** Whether a query picks issues or pull requests itself (type:any counts). */
export function hasKind(q: string): boolean {
  return qualifiers(q).some((x) => (x.name === "is" || x.name === "type") && ["issue", "pr", "pull-request", "any"].includes(x.value.toLowerCase()));
}

/** Whether a query picks open or closed itself (state:any counts). */
export function hasState(q: string): boolean {
  return qualifiers(q).some((x) => x.name === "state" || (x.name === "is" && ["open", "closed", "merged", "unmerged"].includes(x.value.toLowerCase())));
}

/** The query a trigger sends: open issues unless it says otherwise, Night Shift's own syntax turned into GitHub's. */
export function triggerQuery(q: string, now: Date = new Date()): string {
  const own = q.replace(/(^|\s)(type|state):any(?=\s|$)/gi, " ");
  const parts = [hasKind(q) ? "" : "is:issue", hasState(q) ? "" : "is:open", expandDates(own.trim(), now)];
  return parts
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

// ───────────── the designer's model ─────────────

export type Kind = "issue" | "pr" | "any";
export type State = "open" | "closed" | "merged" | "unmerged" | "any";
export type Scope = { type: "repo" | "org" | "user"; value: string };

/** One condition: a row of `CONDITIONS` and its value (empty for one that needs none). */
export interface Cond {
  id: string;
  value: string;
  neg?: boolean;
}

export interface Search {
  kind: Kind;
  state: State;
  /** Where to look. Empty: the project's repos. */
  where: Scope[];
  conds: Cond[];
  /** Words to look for (GitHub's plain search terms). */
  words: string;
  /** What the designer can't show, kept as it was typed. */
  other: string[];
}

export type Input = "labels" | "user" | "text" | "choice" | "number" | "date" | "none";

export interface CondDef {
  id: string;
  /** In the add menu. */
  label: string;
  group: "Labels" | "People" | "Planning" | "Pull requests" | "Dates" | "Activity" | "Text" | "More";
  /** The GitHub qualifier. */
  q: string;
  /** For a condition that is always the same qualifier and value, e.g. no:label. */
  fixed?: string;
  input: Input;
  choices?: Record<string, string>;
  /** It can be turned around ("not …"). */
  negatable?: boolean;
  /** Only pull requests have it. */
  pr?: boolean;
  /** Says it, value in hand. */
  say(value: string, neg: boolean): string;
  /** A first value when it's added. */
  start?: string;
  hint?: string;
  /** Which code hosts' triggers understand it. Default: GitHub only. */
  hosts?: Host[];
}

/** The code hosts whose triggers use this search language (GitHub's syntax; Azure DevOps translates it). */
export type Host = "github" | "azure-devops";
const BOTH: Host[] = ["github", "azure-devops"];
const ADO: Host[] = ["azure-devops"];

/** The conditions a host's triggers understand. */
export function conditionsFor(host: Host = "github"): CondDef[] {
  return CONDITIONS.filter((c) => (c.hosts ?? ["github"]).includes(host));
}

const list = (v: string) => splitList(v).join(" or ");
const who = (v: string) => (v === "@me" ? "me" : v);

/** Every condition the designer can make, in the add menu's order. */
export const CONDITIONS: CondDef[] = [
  { id: "label", label: "Has a label", group: "Labels", q: "label", input: "labels", negatable: true, hosts: BOTH, say: (v, n) => (n ? `not labelled ${list(v)}` : `labelled ${list(v)}`), hint: "Any of these. Add the condition again to need all of them." },
  { id: "no-label", label: "Has no labels", group: "Labels", q: "no", fixed: "label", input: "none", hosts: BOTH, say: () => "with no labels" },
  { id: "author", label: "Opened by…", group: "People", q: "author", input: "user", negatable: true, hosts: BOTH, say: (v, n) => `${n ? "not opened" : "opened"} by ${who(v)}`, hint: "A login, @me, or app/name for a bot." },
  { id: "assignee", label: "Assigned to…", group: "People", q: "assignee", input: "user", negatable: true, hosts: BOTH, say: (v, n) => `${n ? "not assigned" : "assigned"} to ${who(v)}` },
  { id: "no-assignee", label: "Assigned to no one", group: "People", q: "no", fixed: "assignee", input: "none", hosts: BOTH, say: () => "with no one assigned" },
  { id: "mentions", label: "Mentions…", group: "People", q: "mentions", input: "user", negatable: true, say: (v, n) => `${n ? "not mentioning" : "mentioning"} ${who(v)}` },
  { id: "commenter", label: "Commented on by…", group: "People", q: "commenter", input: "user", negatable: true, say: (v, n) => `${n ? "not commented on" : "commented on"} by ${who(v)}` },
  { id: "involves", label: "Involves…", group: "People", q: "involves", input: "user", negatable: true, say: (v, n) => `${n ? "not involving" : "involving"} ${who(v)}`, hint: "Opened by, assigned to, mentioning or commented on by them." },
  { id: "team", label: "Mentions a team…", group: "People", q: "team", input: "text", say: (v) => `mentioning team ${v}`, hint: "org/team" },
  { id: "milestone", label: "In milestone…", group: "Planning", q: "milestone", input: "text", negatable: true, say: (v, n) => `${n ? "not in" : "in"} milestone ${v}` },
  { id: "no-milestone", label: "In no milestone", group: "Planning", q: "no", fixed: "milestone", input: "none", say: () => "in no milestone" },
  { id: "project", label: "In project…", group: "Planning", q: "project", input: "text", say: (v) => `in project ${v}`, hint: "owner/number, e.g. github/57" },
  { id: "no-project", label: "In no project", group: "Planning", q: "no", fixed: "project", input: "none", say: () => "in no project" },
  { id: "wit", label: "Work item type…", group: "Planning", q: "wit", input: "text", negatable: true, hosts: ADO, say: (v, n) => `${n ? "not of type" : "of type"} ${list(v)}`, hint: "Bug, User Story, Task… Any of these, comma separated." },
  { id: "area", label: "In area path…", group: "Planning", q: "area", input: "text", negatable: true, hosts: ADO, say: (v, n) => `${n ? "not in" : "in"} area ${v}`, hint: "Project\\Team: this area and the areas under it." },
  { id: "iteration", label: "In iteration…", group: "Planning", q: "iteration", input: "text", negatable: true, hosts: ADO, say: (v, n) => `${n ? "not in" : "in"} iteration ${v}`, hint: "Project\\Sprint 12: this iteration and the ones under it." },
  { id: "reason", label: "Closed as…", group: "Planning", q: "reason", input: "choice", choices: { completed: "completed", "not planned": "not planned" }, say: (v) => `closed as ${v}`, start: "completed" },
  { id: "linked-pr", label: "Has a linked pull request", group: "Planning", q: "linked", fixed: "pr", input: "none", negatable: true, say: (_, n) => (n ? "without a linked pull request" : "with a linked pull request") },
  { id: "linked-issue", label: "Linked to an issue", group: "Pull requests", q: "linked", fixed: "issue", input: "none", negatable: true, pr: true, say: (_, n) => (n ? "not linked to an issue" : "linked to an issue") },
  { id: "draft", label: "Draft or ready", group: "Pull requests", q: "draft", input: "choice", choices: { true: "drafts", false: "ready for review" }, pr: true, hosts: BOTH, say: (v) => (v === "true" ? "that are drafts" : "ready for review"), start: "false" },
  {
    id: "review",
    label: "Review status",
    group: "Pull requests",
    q: "review",
    input: "choice",
    choices: { none: "not reviewed", required: "review required", approved: "approved", changes_requested: "changes requested" },
    pr: true,
    hosts: BOTH,
    say: (v) => ({ none: "not reviewed yet", required: "needing a review", approved: "approved", changes_requested: "with changes requested" })[v] ?? `review ${v}`,
    start: "required",
  },
  { id: "review-requested", label: "Review requested from…", group: "Pull requests", q: "review-requested", input: "user", pr: true, hosts: BOTH, say: (v) => `waiting for ${who(v)}'s review` },
  { id: "reviewed-by", label: "Reviewed by…", group: "Pull requests", q: "reviewed-by", input: "user", negatable: true, pr: true, hosts: BOTH, say: (v, n) => `${n ? "not reviewed" : "reviewed"} by ${who(v)}` },
  { id: "team-review-requested", label: "Review requested from a team…", group: "Pull requests", q: "team-review-requested", input: "text", pr: true, say: (v) => `waiting for team ${v}'s review`, hint: "org/team" },
  { id: "head", label: "From branch…", group: "Pull requests", q: "head", input: "text", negatable: true, pr: true, hosts: BOTH, say: (v, n) => `${n ? "not from" : "from"} branch ${v}` },
  { id: "base", label: "Into branch…", group: "Pull requests", q: "base", input: "text", negatable: true, pr: true, hosts: BOTH, say: (v, n) => `${n ? "not into" : "into"} branch ${v}` },
  { id: "status", label: "Checks…", group: "Pull requests", q: "status", input: "choice", choices: { success: "passing", failure: "failing", pending: "running" }, pr: true, say: (v) => `with checks ${({ success: "passing", failure: "failing", pending: "running" } as Record<string, string>)[v] ?? v}`, start: "failure" },
  { id: "created", label: "Opened…", group: "Dates", q: "created", input: "date", hosts: BOTH, say: (v) => `opened ${sayDate(v)}`, start: ">=@today-7d" },
  { id: "updated", label: "Updated…", group: "Dates", q: "updated", input: "date", hosts: BOTH, say: (v) => `updated ${sayDate(v)}`, start: ">=@today-7d" },
  { id: "closed", label: "Closed…", group: "Dates", q: "closed", input: "date", hosts: BOTH, say: (v) => `closed ${sayDate(v)}`, start: ">=@today-7d" },
  { id: "merged", label: "Merged…", group: "Dates", q: "merged", input: "date", pr: true, hosts: BOTH, say: (v) => `merged ${sayDate(v)}`, start: ">=@today-7d" },
  { id: "comments", label: "Number of comments", group: "Activity", q: "comments", input: "number", hosts: BOTH, say: (v) => `with ${sayNumber(v)} comments`, start: ">5" },
  { id: "reactions", label: "Number of reactions", group: "Activity", q: "reactions", input: "number", say: (v) => `with ${sayNumber(v)} reactions`, start: ">5" },
  { id: "interactions", label: "Comments and reactions", group: "Activity", q: "interactions", input: "number", say: (v) => `with ${sayNumber(v)} comments and reactions`, start: ">10" },
  { id: "in", label: "Look for the words only in…", group: "Text", q: "in", input: "choice", choices: { title: "the title", body: "the body", comments: "comments", "title,body": "the title or body" }, hosts: BOTH, say: (v) => `(words in ${({ title: "the title", body: "the body", comments: "comments", "title,body": "the title or body" } as Record<string, string>)[v] ?? v})`, start: "title" },
  { id: "language", label: "Repo language…", group: "More", q: "language", input: "text", negatable: true, say: (v, n) => `${n ? "not in" : "in"} ${v} repos` },
  { id: "locked", label: "Locked", group: "More", q: "is", fixed: "locked", input: "none", say: () => "locked" },
  { id: "unlocked", label: "Not locked", group: "More", q: "is", fixed: "unlocked", input: "none", say: () => "not locked" },
  { id: "archived", label: "Not in archived repos", group: "More", q: "archived", fixed: "false", input: "none", say: () => "not in archived repos" },
  { id: "public", label: "In public repos", group: "More", q: "is", fixed: "public", input: "none", say: () => "in public repos" },
  { id: "private", label: "In private repos", group: "More", q: "is", fixed: "private", input: "none", say: () => "in private repos" },
];

export const condDef = (id: string) => CONDITIONS.find((c) => c.id === id);

/** Splits a comma list, keeping "quoted, values" whole. */
export function splitList(v: string): string[] {
  return (v.match(/"[^"]*"|[^,]+/g) ?? []).map((x) => x.replace(/^"|"$/g, "").trim()).filter(Boolean);
}

/** A comma list, each value with a space or comma in quotes. */
export function joinList(values: string[]): string {
  return values.map(quote).join(",");
}

function quote(v: string): string {
  return /[\s,"]/.test(v) ? `"${v.replace(/"/g, "")}"` : v;
}

const UNIT: Record<string, string> = { d: "day", w: "week" };
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A date value in words: >=@today-14d is "in the last 14 days". */
export function sayDate(v: string): string {
  let m = v.match(/^>=?@today-(\d+)([dw])$/);
  if (m) return `in the last ${plural(Number(m[1]), UNIT[m[2]!]!)}`;
  m = v.match(/^<=?@today-(\d+)([dw])$/);
  if (m) return `more than ${plural(Number(m[1]), UNIT[m[2]!]!)} ago`;
  m = v.match(/^>=?(\d{4}-\d{2}-\d{2})$/);
  if (m) return `since ${m[1]}`;
  m = v.match(/^<=?(\d{4}-\d{2}-\d{2})$/);
  if (m) return `before ${m[1]}`;
  m = v.match(/^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/);
  if (m) return `between ${m[1]} and ${m[2]}`;
  return v;
}

export type DateMode = "last" | "ago" | "since" | "before" | "between";
/** A date condition as its editor shows it. What isn't filled in yet is empty. */
export interface DateParts {
  mode: DateMode;
  n: string;
  unit: string;
  a: string;
  b: string;
}

export function readDate(value: string): DateParts {
  const p: DateParts = { mode: "last", n: "7", unit: "d", a: "", b: "" };
  const day = "(\\d{4}-\\d{2}-\\d{2})?";
  let m = value.match(/^([<>])=?@today-(\d*)([dw])$/);
  if (m) return { ...p, mode: m[1] === ">" ? "last" : "ago", n: m[2]!, unit: m[3]! };
  m = value.match(new RegExp(`^([<>])=?${day}$`));
  if (m) return { ...p, mode: m[1] === ">" ? "since" : "before", a: m[2] ?? "" };
  m = value.match(new RegExp(`^${day}\\.\\.${day}$`));
  return m ? { ...p, mode: "between", a: m[1] ?? "", b: m[2] ?? "" } : p;
}

export const writeDate = (p: DateParts): string =>
  p.mode === "last" ? `>=@today-${p.n}${p.unit}` : p.mode === "ago" ? `<@today-${p.n}${p.unit}` : p.mode === "since" ? `>=${p.a}` : p.mode === "before" ? `<${p.a}` : `${p.a}..${p.b}`;

/** Whether a condition still lacks its value (a label to pick, a date to choose). GitHub would refuse it, so it's left out of the query until then. */
export function unfinished(c: Cond): boolean {
  const def = condDef(c.id);
  if (!def || def.fixed) return false;
  if (def.input === "date" || def.input === "number") return /^(>=|<=|>|<)?$|^\.\.|\.\.$|@today-[dw]$/.test(c.value.trim());
  return def.input === "labels" ? !splitList(c.value).length : !c.value.trim();
}

/** A count in words: >5 is "more than 5". */
export function sayNumber(v: string): string {
  let m = v.match(/^(>=|<=|>|<)(\d+)$/);
  if (m) return `${({ ">": "more than", ">=": "at least", "<": "fewer than", "<=": "at most" } as Record<string, string>)[m[1]!]} ${m[2]}`;
  m = v.match(/^(\d+)\.\.(\d+)$/);
  if (m) return `${m[1]} to ${m[2]}`;
  return v;
}

const TOKEN = /-?[A-Za-z-]+:(?:"[^"]*"|[^\s",]+)(?:,(?:"[^"]*"|[^\s",]+))*|"[^"]*"|\S+/g;

/** Whether a query uses what the designer can't show as conditions: AND, OR, NOT or brackets. */
export function isAdvanced(q: string): boolean {
  return (q.match(TOKEN) ?? []).some((t) => t === "AND" || t === "OR" || t === "NOT" || t.startsWith("(") || t.endsWith(")"));
}

/** Reads a query into the designer's model. What it can't show goes into `other`, unchanged. */
export function parseSearch(q: string): Search {
  const s: Search = { kind: "issue", state: "open", where: [], conds: [], words: "", other: [] };
  let kind = false;
  let state = false;
  const words: string[] = [];
  for (const t of q.match(TOKEN) ?? []) {
    const m = t.match(/^(-?)([A-Za-z-]+):(.+)$/);
    if (!m) {
      if (t === "AND" || t === "OR" || t === "NOT" || t.startsWith("(") || t.endsWith(")")) s.other.push(t);
      else words.push(t);
      continue;
    }
    const neg = m[1] === "-";
    const name = m[2]!.toLowerCase();
    const raw = m[3]!;
    const value = raw.replace(/^"|"$/g, "");
    const low = value.toLowerCase();
    if (!neg && (name === "is" || name === "type") && ["issue", "pr", "pull-request", "any"].includes(low)) {
      s.kind = low === "issue" ? "issue" : low === "any" ? "any" : "pr";
      kind = true;
      continue;
    }
    if (!neg && ((name === "is" && ["open", "closed", "merged", "unmerged"].includes(low)) || (name === "state" && ["open", "closed", "any"].includes(low)))) {
      s.state = low as State;
      state = true;
      continue;
    }
    if (!neg && (name === "repo" || name === "org" || name === "user")) {
      s.where.push({ type: name, value });
      continue;
    }
    const fixed = CONDITIONS.find((c) => c.fixed && c.q === name && c.fixed === low && (!neg || c.negatable));
    if (fixed) {
      s.conds.push({ id: fixed.id, value: "", ...(neg ? { neg } : {}) });
      continue;
    }
    const def = CONDITIONS.find((c) => !c.fixed && c.q === name && (!neg || c.negatable) && (c.input !== "choice" || !c.choices || Object.hasOwn(c.choices, value)));
    if (def) {
      s.conds.push({ id: def.id, value: def.input === "labels" ? joinList(splitList(raw)) : value, ...(neg ? { neg } : {}) });
      continue;
    }
    s.other.push(t);
  }
  // A query that says neither still means open issues: that's what a trigger takes.
  if (!kind) s.kind = "issue";
  if (!state) s.state = "open";
  s.words = words.join(" ");
  return s;
}

/** Writes the designer's model as a query. */
export function writeSearch(s: Search): string {
  const out: string[] = [];
  out.push(s.kind === "issue" ? "is:issue" : s.kind === "pr" ? "is:pr" : "type:any");
  out.push(s.state === "open" || s.state === "closed" || s.state === "merged" || s.state === "unmerged" ? `is:${s.state}` : "state:any");
  for (const w of s.where) if (w.value.trim()) out.push(`${w.type}:${quote(w.value.trim())}`);
  for (const c of s.conds) {
    const def = condDef(c.id);
    if (!def || unfinished(c)) continue;
    const v = def.fixed ?? (def.input === "labels" ? joinList(splitList(c.value)) : def.input === "date" || def.input === "number" ? c.value.trim() : quote(c.value.trim()));
    if (!v) continue;
    out.push(`${c.neg && def.negatable ? "-" : ""}${def.q}:${v}`);
  }
  if (s.words.trim()) out.push(s.words.trim());
  out.push(...s.other);
  return out.join(" ");
}

const KINDS: Record<Kind, string> = { issue: "issues", pr: "pull requests", any: "issues and pull requests" };
const STATES: Record<State, string> = { open: "open", closed: "closed", merged: "merged", unmerged: "unmerged", any: "all" };

/** The search in words, in parts the designer makes clickable. */
export function sentence(s: Search, host: Host = "github"): { state: string; kind: string; where: string; conds: string[]; words: string } {
  const kinds = host === "azure-devops" ? { issue: "work items", pr: "pull requests", any: "work items and pull requests" } : KINDS;
  const where = s.where.length ? `in ${s.where.map((w) => (!w.value.trim() ? "…" : w.type === "repo" ? w.value : `${w.type === "org" ? "the org" : "the user"} ${w.value}`)).join(", ")}` : "in the project's repos";
  return {
    state: STATES[s.state],
    kind: kinds[s.kind],
    where,
    conds: s.conds.map((c) => {
      const def = condDef(c.id);
      if (!def) return c.id;
      return unfinished(c) ? `${def.label[0]!.toLowerCase()}${def.label.slice(1).replace(/…$/, "")}…` : def.say(c.value, !!c.neg);
    }),
    words: s.words.trim() ? `containing ${s.words.trim()}` : "",
  };
}

/** The whole sentence as text, e.g. "open issues in the project's repos, labelled bug". */
export function sayAll(s: Search, host: Host = "github"): string {
  const p = sentence(s, host);
  return [`${p.state} ${p.kind} ${p.where}`, ...p.conds, p.words].filter(Boolean).join(", ");
}
