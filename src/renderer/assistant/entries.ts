import type { PageId, Params } from "../lib";
import type { ReportDraft } from "../../shared/report";
import type { ResearchInfo } from "./ResearchSummary";
import type { CancelChoice } from "../cancel-choices";
import type { Turn } from "./turn";

/** The Assistant's data: what a conversation holds, and what the engine's commands for it answer. */

export interface EngineCommand {
  name: string;
  access: "read" | "write";
  summary: string;
}

export interface Attach {
  cmd: string;
  args?: unknown;
  /** If it can't be gathered, the ask goes on without it. */
  optional?: boolean;
}

export interface Skill {
  name: string;
  summary: string;
  usage: string;
  source: "built-in" | "yours";
  kind: "ai" | "opens" | "design" | "report";
  data: Attach[];
  file?: string;
  problem?: string;
}

export interface SkillList {
  folder: string;
  folderExists: boolean;
  skills: Skill[];
  problems: { file: string; error: string }[];
  providers: number;
  task: string;
}

export interface Answer {
  text: string;
  provider: string;
  providerName: string;
  model: string | null;
  reason: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  costUsd: number | null;
  costSource: string;
  durationMs: number;
  callId: number | null;
  skill: string | null;
  attached: { cmd: string; args?: unknown; chars: number; truncated: boolean }[];
  /** The reference sent with it: the user guide, and the catalog parts for a pipeline question. */
  reference?: string[];
  /** Changes offered to the pipeline that was in the editor. */
  changes?: { label: string; config: unknown; problems: { level: string; message: string }[] }[];
  /** Changes the AI offered that weren't valid, with why. */
  dropped?: string[];
  changesOff?: string;
  /** The pipeline the changes are for, and its fingerprint when asked (set here, not by the host). */
  editing?: { pipeline: string; base: string; /** The editor's config when asked, to mark what a change adds or alters. */ config?: unknown };
  /** The owner asked for a new pipeline: the brief the designer is started with. */
  design?: string;
  /** /research: fixes the host checked for the item, offered as buttons. */
  fixes?: Fix[];
  /** Fixes the AI offered that don't apply to the item, with why. */
  droppedFixes?: string[];
  /** The item the fixes are for (set here, not by the host). */
  item?: { id: number; pipeline: string };
}

interface Fix {
  kind: "retry" | "retry-from" | "start-now" | "release" | "run-again" | "cancel" | "open-ask" | "open-pipeline";
  label: string;
  why: string;
  step?: string;
  branch?: number;
}

/** The button for a fix the host checked: plain data (a command typed as if by the owner, which asks to confirm), never a command from the AI. */
export function fixAction(f: Fix, item?: { id: number; pipeline: string }): Action {
  const base = { label: f.label, title: f.why };
  if (!item) return base;
  const id = item.id;
  switch (f.kind) {
    case "retry":
      return { ...base, type: `/run work.retry ${JSON.stringify({ id })}` };
    case "retry-from":
      return { ...base, type: `/run work.retry-from ${JSON.stringify({ id, step: f.step })}` };
    case "start-now":
      return { ...base, type: `/run work.start-now ${JSON.stringify({ id })}` };
    case "release":
      return { ...base, type: `/run work.release ${JSON.stringify({ branch: f.branch })}` };
    case "run-again":
      return { ...base, type: `/run work.run-again ${JSON.stringify({ id })}` };
    case "cancel":
      return { ...base, type: `/cancel ${id}` };
    case "open-ask":
      return { ...base, go: { page: "work", params: { id: String(id) } } };
    case "open-pipeline":
      return { ...base, go: { page: "pipelines", params: { id: item.pipeline } } };
  }
}

/** A change to put in a pipeline's editor. */
export interface ChangeOffer {
  pipeline: string;
  label: string;
  config: unknown;
  /** The fingerprint of the pipeline it was made from. */
  base: string;
  /** Put it in even though the pipeline has changed since. */
  force?: boolean;
}

export interface WorkItem {
  id: number;
  pipeline: string;
  stage: string;
  title: string;
  reason?: string | null;
  running?: boolean;
  updatedAt?: number;
}

/** A button under an entry. Plain data, so a saved conversation keeps its buttons. */
export interface Action {
  label: string;
  /** Opens a page. */
  go?: { page: PageId; params?: Params };
  /** Runs this as if typed. */
  type?: string;
  /** Tooltip. */
  title?: string;
  /** Runs this engine command (one that needs no confirming, such as opening the skills folder). */
  exec?: string;
  /** Puts a change in the pipeline's editor, unsaved. */
  change?: ChangeOffer;
}

export interface SessionInfo {
  id: number;
  title: string;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
  messages: number;
}

export type Said = { who: "you" | "ai"; text: string };

/** What the designer would make from its draft (design.show). */
export interface DraftSummary {
  pipelines: { id: string; name: string; steps: number; errors: string[]; warnings: string[]; graph?: { triggers: any[]; steps: any[]; edges: { from: string; to: string; output?: string }[] } }[];
  connectors: { id: string; name: string; type: string }[];
  programs?: { id: string; name: string; line: string }[];
  presets: string[];
  secrets: { scope: string; id: string; name: string }[];
}

export interface Draft {
  id: string;
  path: string;
  ok: boolean;
  error?: string;
  summary?: DraftSummary;
  checkedAt: number;
}

/** A design chat on the host (design.show). */
export interface DesignChat {
  id: string;
  messages: { who: "you" | "ai" | "note"; text: string; at: number }[];
  replying: boolean;
  draft: Draft | null;
  imported: { pipelines: string[]; secrets: DraftSummary["secrets"] } | null;
}

/** The conversation open in the panel (or one an answer is still on its way to). */
export interface Session {
  id: number | null;
  entries: Entry[];
  history: Said[];
  /** Saves run one after another, so the first one's id is known to the next. */
  saving: Promise<void>;
  /** The designer's chat on the host for this conversation, once it has one (not saved: chats end with the app). */
  chat?: string;
}

export const newSession = (): Session => ({ id: null, entries: [], history: [], saving: Promise.resolve() });

export type Entry = { id: number } & (
  | { kind: "you"; text: string }
  | { kind: "note"; text: string; tone?: "bad" | "ok"; actions?: Action[]; ai?: boolean }
  | { kind: "result"; title: string; value: unknown; columns?: string[]; actions?: Action[] }
  | { kind: "work"; title: string; items: WorkItem[]; actions?: Action[] }
  | { kind: "help"; skills: Skill[]; one?: { usage: string; summary: string; detail?: string; ai: boolean } }
  | { kind: "skills"; list: SkillList }
  | { kind: "no-provider" }
  | { kind: "thinking"; label: string; design?: boolean }
  | { kind: "ai"; answer: Answer }
  /** /research: the item it is about, as it was then; its answer follows. */
  | { kind: "research"; info: ResearchInfo }
  /** From here on the conversation is designing a pipeline (on), or back to questions (off). */
  | { kind: "design"; on: boolean; chat?: string }
  /** The designer's reply. */
  | { kind: "designer"; text: string }
  /** From here on the conversation is an issue report (on), or back to questions (off). `shot` is the screenshot taken when it started. */
  | { kind: "report"; on: boolean; shot?: string; shotNote?: string }
  /** The report's AI reply. */
  | { kind: "reporter"; text: string }
  /** The report as drafted so far; with `ready` it shows the whole card with File issue. `body` is the owner's own edit. */
  | { kind: "report-draft"; draft: ReportDraft; ready: boolean; body?: string; edited?: boolean; filed?: { ref: string; url: string; shot?: string; shotError?: string } }
  /** The designer's draft as last checked, and what was imported from it. */
  | { kind: "draft"; chat: string; draft: Draft; imported?: { pipelines: string[]; secrets: DraftSummary["secrets"]; project?: string } }
);

type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type NewEntry = DistOmit<Entry, "id">;

export type PlanLink = { role?: string; ref: string; url?: string; summary?: string; title?: string };

export type Pending =
  | { type: "run"; cmd: string; args: Record<string, unknown>; summary: string }
  | { type: "cancel"; id: number; title: string; stage: string; pipeline: string; source: string | null; after: CancelChoice["id"]; plan: { undo: PlanLink[]; manual: PlanLink[]; whenCancelled?: { name: string; steps: { name: string }[] } | null; pipelineGone: boolean } };

/** The conversation, as the parts of the Assistant that write to it see it. */
export interface Conversation {
  change(s: Session, f: (xs: Entry[]) => Entry[]): void;
  addTo(s: Session, e: NewEntry): void;
  waitOn(t: Turn<Session>, label: string | null, design?: boolean): void;
}
