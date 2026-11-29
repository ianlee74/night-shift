/**
 * Hidden HTML-comment markers (SPEC §4.2). Parsing is strict: a marker is one comment of the form
 * `<!-- nightshift:<kind> key=value ... -->` with known keys only. Anything else is ignored, so a
 * near-miss written by a person never counts.
 */

export type MarkerKind =
  | "claim"
  | "spec"
  | "proposal"
  | "question"
  | "run"
  | "ready"
  | "conflict"
  | "release-note"
  | "hold"
  | "handoff";

const KEYS: Record<MarkerKind, { required: string[]; optional: string[] }> = {
  claim: { required: ["job", "run", "instance"], optional: [] },
  /** outcome: ready | closed | other. approval=required when the ticket asks for approval before building. */
  spec: { required: ["run"], optional: ["outcome", "approval"] },
  proposal: { required: ["run"], optional: [] },
  /** job: the job that asked (triage | implement). */
  question: { required: ["run"], optional: ["job"] },
  run: { required: ["id", "ticket", "job", "instance", "player_facing"], optional: [] },
  ready: { required: ["head", "at"], optional: [] },
  conflict: { required: ["head", "base", "at"], optional: [] },
  "release-note": { required: ["tag", "run"], optional: [] },
  /** On a PR: don't merge this head (a resolver gave up). New commits lift it. */
  hold: { required: ["head", "at"], optional: [] },
  /** On a ticket: work in progress pushed to `branch` for another session to continue. */
  handoff: { required: ["branch"], optional: ["run"] },
};

const CLAIM_JOBS = new Set(["triage", "implement", "resolve", "merge"]);
const VALUE = /^[A-Za-z0-9_.:#/@+-]{1,200}$/;
const MARKER = /<!--\s*nightshift:([a-z-]+)((?:\s+[a-z_]+=[^\s>]+)*)\s*-->/g;

export interface Marker {
  kind: MarkerKind;
  fields: Record<string, string>;
  /** Offset of the marker in the text, so callers can look at what follows it. */
  index: number;
}

function isKind(k: string): k is MarkerKind {
  return Object.prototype.hasOwnProperty.call(KEYS, k);
}

export function parseMarkers(text: string): Marker[] {
  const out: Marker[] = [];
  for (const m of text.matchAll(MARKER)) {
    const kind = m[1] ?? "";
    if (!isKind(kind)) continue;
    const fields: Record<string, string> = {};
    let ok = true;
    for (const pair of (m[2] ?? "").trim().split(/\s+/).filter(Boolean)) {
      const eq = pair.indexOf("=");
      const key = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      const spec = KEYS[kind];
      if (!spec.required.includes(key) && !spec.optional.includes(key)) ok = false;
      if (key in fields || !VALUE.test(value)) ok = false;
      fields[key] = value;
    }
    if (!ok || !KEYS[kind].required.every((k) => k in fields)) continue;
    if (!validate(kind, fields)) continue;
    out.push({ kind, fields, index: m.index ?? 0 });
  }
  return out;
}

function validate(kind: MarkerKind, f: Record<string, string>): boolean {
  switch (kind) {
    case "claim":
      return CLAIM_JOBS.has(f.job ?? "");
    case "run":
      return (
        /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#\d+$|^[A-Za-z0-9_-]+#\d+$/.test(f.ticket ?? "") &&
        (f.player_facing === "true" || f.player_facing === "false")
      );
    case "spec":
      return (!f.outcome || ["ready", "closed", "other"].includes(f.outcome)) && (!f.approval || f.approval === "required");
    case "question":
      return !f.job || ["triage", "implement"].includes(f.job);
    case "handoff":
      return /^[A-Za-z0-9_./-]{1,200}$/.test(f.branch ?? "") && !(f.branch ?? "").includes("..");
    case "hold":
    case "ready":
      return /^[0-9a-f]{7,40}$/.test(f.head ?? "") && !Number.isNaN(Date.parse(f.at ?? ""));
    case "conflict":
      return (
        /^[0-9a-f]{7,40}$/.test(f.head ?? "") &&
        /^[0-9a-f]{7,40}$/.test(f.base ?? "") &&
        !Number.isNaN(Date.parse(f.at ?? ""))
      );
    default:
      return true;
  }
}

export function formatMarker(kind: MarkerKind, fields: Record<string, string>): string {
  const spec = KEYS[kind];
  for (const k of spec.required) {
    if (!(k in fields)) throw new Error(`marker ${kind} needs ${k}`);
  }
  const parts = Object.entries(fields).map(([k, v]) => {
    if (!spec.required.includes(k) && !spec.optional.includes(k)) {
      throw new Error(`marker ${kind} has no field ${k}`);
    }
    if (!VALUE.test(v)) throw new Error(`marker ${kind} field ${k} has an unsafe value`);
    return `${k}=${v}`;
  });
  const text = `<!-- nightshift:${kind} ${parts.join(" ")} -->`;
  if (parseMarkers(text).length !== 1) throw new Error(`marker ${kind} would not parse back`);
  return text;
}

export interface Claim {
  job: string;
  run: string;
  instance: string;
  createdAt: Date;
  /** Last time the claim was posted or renewed (edited). Lifetime counts from here. */
  renewedAt: Date;
  released: boolean;
  commentId: number;
  user?: string;
}

export interface CommentLike {
  id: number;
  body: string;
  created_at: string;
  updated_at?: string;
  user?: string;
}

/** A claim is released when its comment ends with "Released." (SPEC §4.2, current W2 rules). */
export function claimsFrom(comments: CommentLike[]): Claim[] {
  const out: Claim[] = [];
  for (const c of comments) {
    for (const m of parseMarkers(c.body)) {
      if (m.kind !== "claim") continue;
      out.push({
        job: m.fields.job!,
        run: m.fields.run!,
        instance: m.fields.instance!,
        createdAt: new Date(c.created_at),
        renewedAt: new Date(c.updated_at ?? c.created_at),
        user: c.user,
        released: /Released\.\s*$/.test(c.body),
        commentId: c.id,
      });
    }
  }
  return out;
}

/** Earliest live claim for a job wins. `lifetimeMs` is per job (triage 2 h, merge 15 min, ...). */
export function liveClaims(claims: Claim[], job: string, lifetimeMs: number, now = new Date()) {
  return claims
    .filter((c) => c.job === job && !c.released && now.getTime() - c.renewedAt.getTime() < lifetimeMs)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.commentId - b.commentId);
}

export function winningClaim(claims: Claim[], job: string, lifetimeMs: number, now = new Date()) {
  return claims
    .filter((c) => c.job === job && !c.released && now.getTime() - c.renewedAt.getTime() < lifetimeMs)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.commentId - b.commentId)[0];
}
