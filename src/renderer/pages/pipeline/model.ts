/**
 * The Flow drawing, worked out from the configs alone (no measuring): four columns of worker cards
 * (Triage → Builders → Outlets → Monitors), one row ("port") on a triage card per route, and
 * right-angled wires. Each wire leaves its own port, so route labels never sit on a wire.
 */

export const CARD_W = 220;
export const GAP = 116;
/** Height of a card's top part: name, module, connectors, counts. */
export const HEAD = 88;
export const ROW = 28;
const TOP = 26;
const VGAP = 16;
const PAD = 8;
/** Where a wire meets a card that has no port for it. */
const MID = 30;

/** Only what the layout reads of the configs (this file imports nothing, so tests can load it as is). */
export type Role = "triage" | "builder" | "outlet" | "monitor";
export interface Pipeline {
  id: string;
  triage: string;
  intake: { connector: string }[];
  routes: { type: string; target?: string; description?: string; builder?: string; outlet?: string; monitor?: string }[];
}
export interface Worker {
  id: string;
  name: string;
  role: Role;
  module: string;
  enabled: boolean;
  automation: boolean;
  accepts: { type: string; target?: string }[];
  grants: { connector: string }[];
  intervalSec: number;
}
export interface Connector {
  id: string;
  name: string;
}

export const ROLES: Role[] = ["triage", "builder", "outlet", "monitor"];
export const COLUMN_LABEL: Record<Role, string> = { triage: "Triage", builder: "Builders", outlet: "Outlets", monitor: "Monitors" };

export type Row =
  | { kind: "group"; pipeline: string }
  | { kind: "port"; key: string; pipeline: string; /** Index in the pipeline's routes; -1 when matched by what builders accept. */ route: number; label: string; title: string; implied: boolean; y: number }
  | { kind: "add"; pipeline: string };
export type PortRow = Extract<Row, { kind: "port" }>;

export interface Card {
  /** `<role>:<id>`, the same key the engine's flow graph uses for the worker. */
  key: string;
  id: string;
  role: Role;
  name: string;
  module: string;
  /** The connectors it uses, in a few words. */
  uses: string;
  /** Named by a pipeline but not there (removed, or another role). */
  missing: boolean;
  enabled: boolean;
  automation: boolean;
  /** Pipelines that use it. */
  pipelines: string[];
  rows: Row[];
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Wire {
  key: string;
  d: string;
  /** The arrowhead at the far end. */
  head: string;
  kind: "route" | "deliver" | "follow";
  /** Not named by the pipeline: matched by what the next worker accepts. */
  implied: boolean;
  pipelines: string[];
  /** The port it leaves from, for route wires. */
  port?: string;
  from: string;
  to: string;
  title: string;
}

export interface Layout {
  cards: Card[];
  wires: Wire[];
  columns: { role: Role; label: string; x: number }[];
  width: number;
  height: number;
}

export const every = (sec: number) => (sec % 3600 === 0 ? `${sec / 3600}h` : sec % 60 === 0 ? `${sec / 60}m` : `${sec}s`);
const kindLabel = (t: { type: string; target?: string }) => (t.target ? `${t.type} · ${t.target}` : t.type);
const accepts = (w: { accepts: { type: string; target?: string }[] }, t: { type: string; target?: string }) => w.accepts.some((a) => a.type === t.type && (!a.target || !t.target || a.target === t.target));

/** A right-angled path from (x1,y1) to (x2,y2) that turns at x = mx, with small rounded corners. */
export function ortho(x1: number, y1: number, x2: number, y2: number, mx: number): string {
  const dy = y2 - y1;
  if (Math.abs(dy) < 0.5) return `M${x1} ${y1}H${x2}`;
  const r = Math.max(0, Math.min(6, Math.abs(dy) / 2, mx - x1, x2 - mx));
  const s = dy > 0 ? 1 : -1;
  return `M${x1} ${y1}H${mx - r}Q${mx} ${y1} ${mx} ${y1 + s * r}V${y2 - s * r}Q${mx} ${y2} ${mx + r} ${y2}H${x2}`;
}

interface Edge {
  from: string;
  /** A port's key when the wire leaves a port. */
  port?: string;
  to: string;
  kind: Wire["kind"];
  implied: boolean;
  pipelines: string[];
  label?: string;
}

/**
 * Lays out the pipelines given. `all` adds every worker (also the unused ones) and names each
 * pipeline on its triage card; `edit` adds the "+ Add route" row.
 */
export function layoutFlow(pipelines: Pipeline[], workers: Worker[], connectors: Connector[], opts: { all?: boolean; edit?: boolean } = {}): Layout {
  const byId = new Map(workers.map((w) => [w.id, w]));
  const cname = (id: string) => connectors.find((c) => c.id === id)?.name ?? id;
  const cards = new Map<string, Card>();
  const intakes = new Map<string, Set<string>>();

  const ensure = (role: Role, id: string): Card => {
    const key = `${role}:${id}`;
    let c = cards.get(key);
    if (c) return c;
    const w = byId.get(id);
    const ok = !!w && w.role === role;
    c = { key, id, role, name: w?.name ?? id, module: ok ? w.module : w ? `a ${w.role}, not a ${role}` : "no such worker", uses: "", missing: !ok, enabled: w?.enabled ?? false, automation: w?.automation ?? false, pipelines: [], rows: [], x: 0, y: 0, w: CARD_W, h: 0 };
    cards.set(key, c);
    return c;
  };
  const use = (c: Card, p: Pipeline) => {
    if (!c.pipelines.includes(p.id)) c.pipelines.push(p.id);
    return c;
  };
  const ofRole = (role: Role) => workers.filter((w) => w.role === role);

  const edges: Edge[] = [];
  const edge = (e: Edge) => {
    const old = edges.find((o) => o.from === e.from && o.port === e.port && o.to === e.to);
    if (!old) return void edges.push(e);
    // A pipeline naming the connection outranks one implied by what workers accept.
    old.implied &&= e.implied;
    for (const p of e.pipelines) if (!old.pipelines.includes(p)) old.pipelines.push(p);
  };

  for (const p of pipelines) {
    const tri = use(ensure("triage", p.triage), p);
    const seen = (intakes.get(tri.key) ?? new Set<string>());
    for (const i of p.intake) seen.add(cname(i.connector));
    intakes.set(tri.key, seen);
    if (opts.all) tri.rows.push({ kind: "group", pipeline: p.id });
    // Same rule as routing: a pipeline with routes uses only those; one without takes every builder's kinds.
    const routes: { type: string; target?: string; description?: string; builder?: string; outlet?: string; monitor?: string; index: number }[] = p.routes.map((r, index) => ({ ...r, index }));
    if (!routes.length) for (const b of ofRole("builder")) for (const a of b.accepts) if (!routes.some((r) => r.type === a.type && r.target === a.target)) routes.push({ type: a.type, target: a.target, index: -1 });
    for (const r of routes) {
      const implied = r.index < 0;
      const port = implied ? `${p.id}~${r.type}/${r.target ?? ""}` : `${p.id}#${r.index}`;
      tri.rows.push({ kind: "port", key: port, pipeline: p.id, route: r.index, label: kindLabel(r), title: r.description ?? "", implied, y: 0 });
      const builders = r.builder ? [use(ensure("builder", r.builder), p)] : ofRole("builder").filter((b) => accepts(b, r)).map((b) => use(ensure("builder", b.id), p));
      for (const b of builders) {
        edge({ from: tri.key, port, to: b.key, kind: "route", implied: implied || !r.builder, pipelines: [p.id], label: kindLabel(r) });
        const bw = byId.get(b.id);
        const outlets = r.outlet ? [use(ensure("outlet", r.outlet), p)] : ofRole("outlet").filter((o) => bw?.accepts.some((a) => accepts(o, a))).map((o) => use(ensure("outlet", o.id), p));
        for (const o of outlets) {
          edge({ from: b.key, to: o.key, kind: "deliver", implied: !r.outlet, pipelines: [p.id] });
          const ow = byId.get(o.id);
          const monitors = r.monitor ? [use(ensure("monitor", r.monitor), p)] : ofRole("monitor").filter((m) => ow?.accepts.some((a) => accepts(m, a))).map((m) => use(ensure("monitor", m.id), p));
          for (const m of monitors) edge({ from: o.key, to: m.key, kind: "follow", implied: !r.monitor, pipelines: [p.id] });
        }
      }
    }
    if (opts.edit) tri.rows.push({ kind: "add", pipeline: p.id });
  }
  if (opts.all) for (const w of workers) ensure(w.role, w.id);

  // What each card uses, in a few words.
  for (const c of cards.values()) {
    const w = byId.get(c.id);
    const grants = [...new Set((w?.grants ?? []).map((g) => cname(g.connector)))];
    if (c.role === "triage") {
      const from = [...(intakes.get(c.key) ?? [])];
      c.uses = from.length ? `← ${from.join(", ")}` : "no intake yet";
    } else if (c.role === "outlet") c.uses = grants.length ? `→ ${grants.join(", ")}` : "no connectors";
    else if (c.role === "monitor") c.uses = `${grants.length ? `watches ${grants.join(", ")} · ` : ""}every ${every(w?.intervalSec ?? 300)}`;
    else c.uses = grants.length ? `uses ${grants.join(", ")}` : "no connectors";
  }

  // ── positions: one column per role, cards stacked ──
  const columns = ROLES.map((role, i) => ({ role, label: COLUMN_LABEL[role], x: i * (CARD_W + GAP) }));
  let height = 0;
  for (const col of columns) {
    let y = TOP;
    for (const c of cards.values()) {
      if (c.role !== col.role) continue;
      c.x = col.x;
      c.y = y;
      c.h = HEAD + c.rows.length * ROW + (c.rows.length ? PAD : 0);
      c.rows.forEach((r, i) => {
        if (r.kind === "port") r.y = c.y + HEAD + i * ROW + ROW / 2;
      });
      y += c.h + VGAP;
    }
    height = Math.max(height, y - VGAP + 4);
  }

  // ── wires ──
  const portY = new Map<string, number>();
  for (const c of cards.values()) for (const r of c.rows) if (r.kind === "port") portY.set(r.key, r.y);
  const ends = edges.map((e) => {
    const a = cards.get(e.from)!;
    const b = cards.get(e.to)!;
    return { e, a, b, x1: a.x + a.w, y1: e.port ? portY.get(e.port)! : a.y + MID, x2: b.x, y2: 0 };
  });
  // Where each wire meets its target: a single wire comes straight in when it can; several spread out.
  for (const b of cards.values()) {
    const inc = ends.filter((w) => w.b === b).sort((p, q) => p.y1 - q.y1);
    if (inc.length === 1) inc[0]!.y2 = Math.min(Math.max(inc[0]!.y1, b.y + 14), b.y + b.h - 14);
    else {
      const step = Math.min(10, (HEAD - 28) / Math.max(1, inc.length - 1));
      inc.forEach((w, i) => (w.y2 = Math.round(b.y + HEAD / 2 + (i - (inc.length - 1) / 2) * step)));
    }
  }
  // Each source gets its own vertical lane in the space between two columns.
  const wires: Wire[] = [];
  for (const col of columns.slice(0, -1)) {
    const here = ends.filter((w) => w.a.role === col.role);
    const sources = [...new Set(here.filter((w) => Math.abs(w.y1 - w.y2) >= 0.5).sort((p, q) => p.y1 - q.y1).map((w) => `${w.e.from}|${w.e.port ?? ""}`))];
    const step = sources.length > 1 ? Math.min(12, (GAP - 48) / (sources.length - 1)) : 0;
    for (const w of here) {
      const lane = Math.max(0, sources.indexOf(`${w.e.from}|${w.e.port ?? ""}`));
      const mx = Math.round(w.x1 + 22 + lane * step);
      const what = w.e.kind === "route" ? `${w.e.label} goes to ${w.b.name}` : w.e.kind === "deliver" ? `${w.a.name} delivers through ${w.b.name}` : `${w.b.name} follows up after ${w.a.name}`;
      wires.push({
        key: `${w.e.from}|${w.e.port ?? ""}|${w.e.to}`,
        d: ortho(w.x1, w.y1, w.x2 - 5, w.y2, mx),
        head: `M${w.x2 - 6} ${w.y2 - 4}L${w.x2} ${w.y2}L${w.x2 - 6} ${w.y2 + 4}Z`,
        kind: w.e.kind,
        implied: w.e.implied,
        pipelines: w.e.pipelines,
        port: w.e.port,
        from: w.e.from,
        to: w.e.to,
        title: `${what}${w.e.implied ? " (matched by what it accepts)" : ""}`,
      });
    }
  }

  return { cards: [...cards.values()], wires, columns, width: columns.length * CARD_W + (columns.length - 1) * GAP, height: Math.max(height, TOP + HEAD) };
}
