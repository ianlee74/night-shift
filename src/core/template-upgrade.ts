import type { DatabaseSync } from "node:sqlite";
import { contentHash, graphHash, type PipelineConfig } from "./graph.js";
import { upgradeTemplate, upgradeValue } from "./rules.js";

/**
 * Moves pipelines from single-brace templates (`{field}`, before file format 3) to `{{field}}`.
 * Only the text Night Shift fills is changed: prompts, questions, Wait's until, checklists, inputs,
 * a git workspace's shared branch, and a schedule's title and key. Rules, names and the rest are left.
 */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

const TEXT_KEYS = ["prompt", "question", "until"] as const;

export function upgradeStep<T>(step: T): T {
  if (!isObj(step)) return step;
  const s: Obj = { ...step };
  for (const k of TEXT_KEYS) if (typeof s[k] === "string") s[k] = upgradeTemplate(s[k] as string);
  if (Array.isArray(s.checklist)) s.checklist = s.checklist.map((c) => (typeof c === "string" ? upgradeTemplate(c) : c));
  if (s.input !== undefined) s.input = upgradeValue(s.input);
  if (isObj(s.workspace) && typeof s.workspace.branch === "string") s.workspace = { ...s.workspace, branch: upgradeTemplate(s.workspace.branch) };
  return s as T;
}

export function upgradeTrigger<T>(trigger: T): T {
  if (!isObj(trigger)) return trigger;
  const t: Obj = { ...trigger };
  for (const k of ["title", "key"]) if (typeof t[k] === "string") t[k] = upgradeTemplate(t[k] as string);
  if (t.input !== undefined) t.input = upgradeValue(t.input);
  return t as T;
}

/** A pipeline (or a preset, whose one step is `step`) with its templates in the `{{field}}` form. */
export function upgradePipeline<T>(p: T): T {
  if (!isObj(p)) return p;
  const out: Obj = { ...p };
  if (Array.isArray(out.steps)) out.steps = out.steps.map(upgradeStep);
  if (Array.isArray(out.triggers)) out.triggers = out.triggers.map(upgradeTrigger);
  if (isObj(out.step)) out.step = upgradeStep(out.step);
  return out as T;
}

/** The owner's Ask me notice (`notify.input`) in the `{{field}}` form. */
export function upgradeOwner<T>(o: T): T {
  if (!isObj(o) || !isObj(o.notify) || o.notify.input === undefined) return o;
  return { ...o, notify: { ...o.notify, input: upgradeValue(o.notify.input) } } as T;
}

/** Database migration: every saved pipeline, preset, pipeline version and the owner's notice. */
export function migrateTemplates(db: DatabaseSync): void {
  const rows = db.prepare("SELECT kind, id, data FROM config WHERE kind IN ('pipeline', 'preset')").all() as { kind: string; id: string; data: string }[];
  const setConfig = db.prepare("UPDATE config SET data = ? WHERE kind = ? AND id = ?");
  for (const r of rows) setConfig.run(JSON.stringify(upgradePipeline(JSON.parse(r.data))), r.kind, r.id);

  // Versions are stored normalized, so their hashes are worked out again from the new text.
  const versions = db.prepare("SELECT pipeline, version, data, content_hash FROM graph_versions").all() as { pipeline: string; version: number; data: string; content_hash: string | null }[];
  const setVersion = db.prepare("UPDATE graph_versions SET data = ?, hash = ?, content_hash = ? WHERE pipeline = ? AND version = ?");
  const setData = db.prepare("UPDATE graph_versions SET data = ? WHERE pipeline = ? AND version = ?");
  for (const v of versions) {
    const n = upgradePipeline(JSON.parse(v.data)) as PipelineConfig;
    let hashes: [string, string | null] | null;
    try {
      hashes = [graphHash(n), v.content_hash === null ? null : contentHash(n)];
    } catch {
      hashes = null; // a row too old or partial to hash: its text is still upgraded
    }
    if (hashes) setVersion.run(JSON.stringify(n), ...hashes, v.pipeline, v.version);
    else setData.run(JSON.stringify(n), v.pipeline, v.version);
  }

  const owner = db.prepare("SELECT value FROM settings WHERE key = 'owner'").get() as { value: string } | undefined;
  if (owner) db.prepare("UPDATE settings SET value = ? WHERE key = 'owner'").run(JSON.stringify(upgradeOwner(JSON.parse(owner.value))));
}

/** The pipeline and project file format Night Shift writes. Format 3 writes templates `{{field}}`. */
export const FILE_FORMAT = 3;

/**
 * A parsed pipeline or project file in the current format: a format 2 file's templates are moved to
 * `{{field}}` (and it's marked 3). Null when it isn't a file Night Shift can read.
 */
export function upgradeFile(doc: unknown): Obj | null {
  if (!isObj(doc)) return null;
  if (doc.nightShift === FILE_FORMAT) return doc;
  if (doc.nightShift !== 2) return null;
  return {
    ...doc,
    nightShift: FILE_FORMAT,
    ...(Array.isArray(doc.pipelines) ? { pipelines: doc.pipelines.map(upgradePipeline) } : {}),
    ...(Array.isArray(doc.presets) ? { presets: doc.presets.map(upgradePipeline) } : {}),
  };
}

/** Why a parsed document isn't a file `upgradeFile` reads. */
export function fileFormatProblem(doc: unknown, what = "Night Shift"): string {
  return isObj(doc) && doc.nightShift === 1
    ? "This is a Night Shift pipeline file from before pipelines were graphs; it can't be imported."
    : `Not a ${what} file (no \`nightShift: ${FILE_FORMAT}\`).`;
}

/** A module's `creates.ref` or `undo.input` template: one with no `{{` was written for single braces and is read that way. */
export function moduleTemplate<T>(v: T): T {
  const strings = JSON.stringify(v ?? "");
  return strings.includes("{{") ? v : upgradeValue(v);
}
