import path from "node:path";
import { parse } from "yaml";
import type { PipelineConfig } from "./graph.js";
import { SAMPLE_TEAMS, type SampleDocsInfo, type SampleGroup, type SampleInput, type SampleTeam } from "../shared/samples.js";
import { SAMPLE_DOC_FILES, SAMPLE_FILES, SAMPLE_GROUP_FILES } from "./samples.generated.js";
import { FILE_FORMAT } from "./template-upgrade.js";

/**
 * Sample pipelines: one YAML file each in samples/ (see samples/README.md), bundled into
 * samples.generated.ts by `npm run samples`. A sample is an ordinary pipeline file plus a `sample:`
 * block with its title and the questions it asks; `${id}` in its strings is filled from the answers.
 */

export type { SampleGroup, SampleInput };

export interface Sample {
  id: string;
  title: string;
  /** One short sentence, for lists and cards. */
  summary: string;
  description: string;
  team: SampleTeam;
  order: number;
  /** Raised whenever a change should reach pipelines made from it (see samples/README.md). */
  version: number;
  advanced: boolean;
  inputs: SampleInput[];
  /** The file's text. */
  yaml: string;
  /** The file, parsed. */
  doc: any;
  /** What it needs, worked out from the pipeline and its questions. */
  needs: string[];
  /** The group it belongs to, if any. */
  group?: string;
  /** Its documentation (samples/docs/<id>.md), as Markdown, if it has any. */
  docs?: string;
}

const KINDS = ["connection", "channel", "repo", "checkout", "folder", "text"] as const;
const ACCESS = ["read", "branch", "push", "pr", "merge"];
const TYPE_NAME: Record<string, string> = { slack: "Slack", github: "GitHub", freshdesk: "Freshdesk", "azure-devops": "Azure DevOps", email: "Email", discord: "Discord" };

const fail = (id: string, m: string): never => {
  throw new Error(`samples/${id}.yaml: ${m}`);
};
/** A one-line summary: short enough for a card. */
const summaryOf = (id: string, v: unknown, what: string): string => {
  const s = text(id, v, what);
  return s.length <= 100 ? s : fail(id, `${what} must be at most 100 characters`);
};
const text = (id: string, v: unknown, what: string): string => (typeof v === "string" && v.trim() ? v : fail(id, `${what} is needed`));

/** Reads a sample file; throws, naming the file, when its `sample:` block or pipeline is wrong. */
export function parseSample(id: string, yaml: string): Sample {
  let doc: any;
  try {
    doc = parse(yaml);
  } catch (err) {
    return fail(id, `not valid YAML: ${(err as Error).message}`);
  }
  if (!doc || doc.nightShift !== FILE_FORMAT) fail(id, `missing \`nightShift: ${FILE_FORMAT}\``);
  const pipelines = Array.isArray(doc.pipelines) ? doc.pipelines : [];
  if (pipelines.length !== 1) fail(id, "a sample holds exactly one pipeline");
  if (pipelines[0].id !== id) fail(id, `its pipeline's id is "${pipelines[0].id}"; it must equal the file name`);
  const m = doc.sample;
  if (!m || typeof m !== "object") return fail(id, "missing the `sample:` block");
  const title = text(id, m.title, "sample.title");
  const summary = summaryOf(id, m.summary, "sample.summary");
  const description = text(id, m.description, "sample.description");
  if (!SAMPLE_TEAMS.includes(m.team)) fail(id, `sample.team must be one of ${SAMPLE_TEAMS.join(", ")}`);
  if (typeof m.order !== "number") fail(id, "sample.order must be a number");
  if (!Number.isInteger(m.version) || m.version < 1) fail(id, "sample.version must be a whole number, 1 or more");
  if (m.group !== undefined && (typeof m.group !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(m.group))) fail(id, "sample.group must be a group's id (lower case letters, digits and -)");
  const inputs: SampleInput[] = [];
  for (const raw of Array.isArray(m.inputs) ? m.inputs : []) {
    const i = raw as SampleInput;
    const at = `input "${i?.id}"`;
    if (!i || typeof i.id !== "string" || !/^[A-Za-z][\w-]*$/.test(i.id)) fail(id, `an input needs an id (letters, digits, - and _)`);
    if (inputs.some((x) => x.id === i.id)) fail(id, `${at} is listed twice`);
    if (!KINDS.includes(i.kind)) fail(id, `${at}: kind must be one of ${KINDS.join(", ")}`);
    text(id, i.label, `${at}: label`);
    text(id, i.help, `${at}: help`);
    if (i.kind === "connection" && !(i.codeHost || i.types?.length)) fail(id, `${at}: a connection input needs types or codeHost`);
    if (i.kind === "channel" && !i.connection) fail(id, `${at}: a channel input names its Slack or Discord connection input`);
    if (i.kind === "repo" && (!i.connection || !ACCESS.includes(i.access ?? ""))) fail(id, `${at}: a repo input needs connection and access (${ACCESS.join(", ")})`);
    if (i.kind === "checkout" && !i.repo) fail(id, `${at}: a checkout input names its repo input`);
    inputs.push(i);
  }
  for (const i of inputs) {
    const ref = i.kind === "channel" || i.kind === "repo" ? i.connection : i.kind === "checkout" ? i.repo : undefined;
    if (ref && !inputs.some((x) => x.id === ref)) fail(id, `input "${i.id}" refers to "${ref}", which isn't an input`);
  }
  return { id, title, summary, description, team: m.team, order: m.order, version: m.version as number, advanced: !!m.advanced, inputs, yaml, doc, needs: needsOf(doc, inputs), ...(m.group ? { group: m.group } : {}) };
}

const stepsOf = (doc: any): any[] => doc.pipelines?.[0]?.steps ?? [];

/** Whether the sample's pipeline declares labels, or searches or steps that need some on the repo. */
function needsLabels(doc: any): boolean {
  const p = doc.pipelines?.[0];
  if (!p) return false;
  if (Array.isArray(p.requirements) && p.requirements.some((r: any) => r?.label)) return true;
  const searched = (p.triggers ?? []).some((t: any) => typeof t?.query?.search === "string" && /(^|\s)-?label:/i.test(t.query.search));
  const tooled = stepsOf(doc).some((s) => ["add_labels", "remove_label"].includes(s.tool) || ((s.tool === "create_issue" || s.tool === "create_issues") && Array.isArray(s.input?.labels) && s.input.labels.length));
  return searched || tooled;
}

function needsOf(doc: any, inputs: SampleInput[]): string[] {
  const out: string[] = [];
  const steps = stepsOf(doc);
  if (steps.some((s) => (s.kind === "decision" && (s.method === "ai" || s.method === "decider")) || s.kind === "build")) out.push("An AI provider");
  for (const i of inputs) {
    if (i.kind === "connection") out.push(i.codeHost ? "A GitHub or Azure DevOps connection" : `A ${(i.types ?? []).map((t) => TYPE_NAME[t] ?? t).join(" or ")} connection`);
    if (i.kind === "folder") out.push("A folder");
  }
  if (steps.some((s) => s.workspace?.type === "git" || s.workspace?.type === "repo")) out.push("A repo with its local checkout");
  if (needsLabels(doc)) out.push("Labels on the repo");
  return out;
}

const docsOf = (id: string) => SAMPLE_DOC_FILES.find((d) => d.id === id)?.text.trim();
const withDocs = <T extends { id: string }>(x: T): T & { docs?: string } => (docsOf(x.id) ? { ...x, docs: docsOf(x.id)! } : x);

export const SAMPLES: Sample[] = SAMPLE_FILES.map((f) => withDocs(parseSample(f.id, f.text))).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

/**
 * Reads a group file (samples/groups/<id>.yaml): its title, description, team and guide. Its members
 * are the samples whose `sample.group` names it, in the order given. Throws, naming the file, when it's wrong.
 */
export function parseGroup(id: string, yaml: string, samples: Pick<Sample, "id" | "group">[]): SampleGroup {
  const at = `groups/${id}`;
  let doc: any;
  try {
    doc = parse(yaml);
  } catch (err) {
    return fail(at, `not valid YAML: ${(err as Error).message}`);
  }
  if (!doc || typeof doc !== "object") return fail(at, "empty");
  const title = text(at, doc.title, "title");
  const summary = summaryOf(at, doc.summary, "summary");
  const description = text(at, doc.description, "description");
  const guide = text(at, doc.guide, "guide");
  if (!SAMPLE_TEAMS.includes(doc.team)) fail(at, `team must be one of ${SAMPLE_TEAMS.join(", ")}`);
  const members = samples.filter((s) => s.group === id).map((s) => s.id);
  if (members.length < 2) fail(at, `a group needs at least two samples with \`sample.group: ${id}\``);
  return { id, title, summary, description, team: doc.team, guide: guide.trim(), members };
}

/** Reads the group files and checks that every sample's group has one. */
export function parseGroups(files: { id: string; text: string }[], samples: Pick<Sample, "id" | "group">[]): SampleGroup[] {
  const groups = files.map((f) => parseGroup(f.id, f.text, samples));
  for (const s of samples) if (s.group && !groups.some((g) => g.id === s.group)) fail(s.id, `sample.group "${s.group}" has no samples/groups/${s.group}.yaml`);
  return groups;
}

export const SAMPLE_GROUPS: SampleGroup[] = parseGroups(SAMPLE_GROUP_FILES, SAMPLES).map(withDocs);

for (const d of SAMPLE_DOC_FILES) if (![...SAMPLES, ...SAMPLE_GROUPS].some((x) => x.id === d.id)) throw new Error(`samples/docs/${d.id}.md: no sample or group has the id "${d.id}"`);

let samplesOverride: Sample[] | undefined;
/** The samples the host works with: the bundled ones. */
export const samplesNow = (): Sample[] => samplesOverride ?? SAMPLES;
/** Tests: work with another list of samples (undefined: the bundled ones again). */
export function setSamplesForTest(list: Sample[] | undefined): void {
  samplesOverride = list;
}

/** What a newer sample version means for a pipeline: the notice and what it can offer. */
export interface SampleUpdate {
  sample: string;
  title: string;
  /** The version the pipeline was made from; null when it wasn't tracked. */
  from: number | null;
  to: number;
  /** Whether Upgrade can work in place (the pipeline knows its sample); otherwise only New from latest. */
  upgrade: boolean;
  group?: string;
}

/**
 * The update notice for a pipeline, or null: its sample has a newer version than the pipeline's
 * origin; or, without an origin, it looks like a sample that has since changed (version 2 or more).
 * A notice dismissed for this version or a later one is hidden.
 */
export function updateFor(
  p: { id: string; steps: { id: string; kind: string }[]; origin?: { sample: string; version: number } },
  samples: Sample[],
  dismissed: Record<string, number> = {},
): SampleUpdate | null {
  let found: SampleUpdate | null = null;
  if (p.origin) {
    const s = samples.find((x) => x.id === p.origin!.sample);
    if (s && s.version > p.origin.version) found = { sample: s.id, title: s.title, from: p.origin.version, to: s.version, upgrade: true, ...(s.group ? { group: s.group } : {}) };
  } else {
    const s = sampleOf(p, samples);
    if (s && s.version >= 2) found = { sample: s.id, title: s.title, from: null, to: s.version, upgrade: false, ...(s.group ? { group: s.group } : {}) };
  }
  return found && (dismissed[p.id] ?? 0) >= found.to ? null : found;
}

/** How much of a sample's steps a pipeline must still have to count as made from it. The closest sample wins. */
const SAME_SAMPLE = 0.5;

/**
 * The sample a pipeline was made from, told by its steps (their ids and kinds), so renamed, edited,
 * copied and imported pipelines are recognized too; undefined when it has too few of any sample's steps.
 */
export function sampleOf(p: { steps: { id: string; kind: string }[] }, list: Sample[] = samplesNow()): Sample | undefined {
  const has = new Set(p.steps.map((s) => `${s.kind}:${s.id}`));
  let best: { sample: Sample; share: number } | undefined;
  for (const sample of list) {
    const own = stepsOf(sample.doc);
    const share = own.filter((s) => has.has(`${s.kind}:${s.id}`)).length / own.length;
    if (share >= SAME_SAMPLE && share > (best?.share ?? 0)) best = { sample, share };
  }
  return best?.sample;
}

/** The documentation that goes with a pipeline: its sample's own, or that of the group the sample is in. */
export function docsFor(p: { steps: { id: string; kind: string }[]; origin?: { sample: string } }): SampleDocsInfo | null {
  const sample = samplesNow().find((x) => x.id === p.origin?.sample) ?? sampleOf(p);
  if (!sample) return null;
  if (sample.docs) return { id: sample.id, title: sample.title, docs: sample.docs, yamls: [sample.yaml] };
  const group = SAMPLE_GROUPS.find((g) => g.id === sample.group);
  return group?.docs ? { id: group.id, title: group.title, docs: group.docs, yamls: group.members.map((m) => samplesNow().find((s) => s.id === m)!.yaml) } : null;
}

type Origin = NonNullable<PipelineConfig["origin"]>;

/**
 * A pipeline for an export: its sample origin without the answers that are local paths (a folder or a
 * checkout), which belong to this PC; they're asked again on Upgrade and New from latest after an import.
 */
export function exportable<T extends { origin?: Origin }>(p: T): T {
  if (!p.origin) return p;
  const sample = samplesNow().find((x) => x.id === p.origin!.sample);
  const local = (k: string, v: string) => (sample ? sample.inputs.some((i) => i.id === k && (i.kind === "folder" || i.kind === "checkout")) : /^([A-Za-z]:[\\/]|\/|\\\\)/.test(v));
  const answers = Object.fromEntries(Object.entries(p.origin.answers ?? {}).filter(([k, v]) => !local(k, v)));
  return { ...p, origin: { ...p.origin, answers } };
}

/** `#name`, a Slack channel id or a Discord one. */
const CHANNEL = /^(#[^\s#]+|[CGD][A-Z0-9]{6,}|\d{15,21})$/;
const REPO = /^[^/\\\s]+\/[^/\\\s]+$/;

/** What's wrong with each answer, by input id. Only checks the shape; whether a folder exists is the host's to check. */
export function checkAnswers(sample: Sample, answers: Record<string, unknown>): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const i of sample.inputs) {
    const v = answers[i.id];
    const given = typeof v === "string" ? v.trim() : "";
    if (!given) {
      if (!i.optional && i.default === undefined) errors[i.id] = "This is needed.";
      continue;
    }
    if ((i.kind === "folder" || i.kind === "checkout") && !path.isAbsolute(given)) errors[i.id] = "Write the full path, e.g. C:\\Users\\you\\Documents\\Inbox.";
    else if (i.kind === "channel" && !CHANNEL.test(given)) errors[i.id] = "Write it as #name, or a channel id.";
    else if (i.kind === "repo" && !REPO.test(given)) errors[i.id] = "Write it as owner/name.";
  }
  return errors;
}

const PLACEHOLDER = /\$\{([A-Za-z][\w-]*)\}/g;

/** Fills `${id}` in every string of a parsed document. A string that is only a placeholder becomes the answer itself. */
export function fillPlaceholders(v: unknown, values: Record<string, unknown>): unknown {
  return substitute(v, values);
}

function substitute(v: unknown, values: Record<string, unknown>): unknown {
  if (typeof v === "string") {
    const whole = /^\$\{([A-Za-z][\w-]*)\}$/.exec(v);
    if (whole && whole[1]! in values) return values[whole[1]!];
    return v.replace(PLACEHOLDER, (all, k: string) => (k in values ? String(values[k] ?? "") : all));
  }
  if (Array.isArray(v)) return v.map((x) => substitute(x, values));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, substitute(x, values)]).filter(([, x]) => x !== undefined));
  return v;
}

export interface Filled {
  doc: any;
  pipelineId: string;
  /** The ids of the sample's own connections, as they were given here. */
  connectorIds: string[];
  /** The sample's own connections: its id for each, and the id it got here. */
  connectorMap: Record<string, string>;
  /** Of `connectorIds`, the ones that already exist and are used again (only with `keep`). */
  reused: string[];
  /** Answers that are wrong, by input id. */
  errors: Record<string, string>;
}

/** Upgrade: the pipeline keeps its id, and each of the sample's own connections its id from last time when it still exists. */
export interface KeepIds {
  pipelineId: string;
  connectors?: Record<string, string>;
}

/**
 * The sample as a pipeline file with its questions answered: placeholders filled, the pipeline and
 * the sample's own connections given ids that aren't taken (and every reference to them rewritten),
 * and the `sample:` block dropped. With wrong answers, `errors` says which, and the document is still filled as far as it can be.
 */
export function fillSample(sample: Sample, answers: Record<string, unknown>, taken: { pipelineTaken(id: string): boolean; connectorTaken(id: string): boolean }, keep?: KeepIds): Filled {
  const errors = checkAnswers(sample, answers);
  const values: Record<string, unknown> = {};
  for (const i of sample.inputs) {
    const v = typeof answers[i.id] === "string" ? (answers[i.id] as string).trim() : "";
    // An optional question left empty leaves out the setting it fills, rather than setting it to nothing.
    values[i.id] = v || i.default || (i.optional ? undefined : "");
  }
  const { sample: _meta, ...rest } = substitute(sample.doc, values) as any;
  const doc = rest;

  const pick = (base: string, isTaken: (id: string) => boolean, used: Set<string>) => {
    let free = base;
    for (let n = 2; isTaken(free) || used.has(free); n++) free = `${base}-${n}`;
    used.add(free);
    return free;
  };
  const pipeline = doc.pipelines[0];
  const pipelineId = keep ? keep.pipelineId : pick(pipeline.id, taken.pipelineTaken, new Set());
  pipeline.id = pipelineId;

  const renamed = new Map<string, string>();
  const usedConnectors = new Set<string>();
  const connectorMap: Record<string, string> = {};
  const reused: string[] = [];
  for (const c of doc.connectors ?? []) {
    const was = keep?.connectors?.[c.id];
    let id: string;
    if (was && taken.connectorTaken(was) && !usedConnectors.has(was)) {
      id = was;
      usedConnectors.add(id);
      reused.push(id);
    } else id = pick(c.id, taken.connectorTaken, usedConnectors);
    connectorMap[c.id] = id;
    if (id !== c.id) renamed.set(c.id, id);
    c.id = id;
  }
  const fix = (o: { connector?: string } | undefined) => {
    if (o?.connector && renamed.has(o.connector)) o.connector = renamed.get(o.connector)!;
  };
  for (const t of pipeline.triggers ?? []) fix(t);
  for (const s of pipeline.steps ?? []) {
    fix(s);
    for (const g of s.grants ?? []) fix(g);
    fix(s.workspace);
  }
  return { doc, pipelineId, connectorIds: (doc.connectors ?? []).map((c: { id: string }) => c.id), connectorMap, reused, errors };
}
