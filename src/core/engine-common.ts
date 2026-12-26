import { type ZodType, z } from "zod";
import type { ProposedAction } from "../sdk/index.js";
import type { FieldType } from "./graph.js";
import type { WorkRow } from "./store.js";

/** What the engine and its parts share: item state keys, the shape of a step's outcome, and small helpers. */

/** An agent run's saved session (item state `ai.run`): what a later run of the step resumes. */
export interface AiRecord {
  sessionId: string;
  status: "running" | "failed" | "done";
  cwd: string;
  /** The step run it belongs to. */
  stepRun?: number;
  /** Messages being delivered, when they aren't just the step's prompt; `full` when one holds that prompt. */
  pending?: { messages: string[]; full: boolean };
}

/** `work.force`: 1 runs the item even when its pipeline is stopped or paused (test items, start now). */
export const FORCE = 1;

/** The undo that reverts commits an item pushed to a shared branch: done by Night Shift itself, not a connector tool. */
export const REVERT_PUSHED = "night-shift:revert-pushed";
/** The undo that deletes a shared branch its item made, only while the remote head is still that item's last push. */
export const DELETE_SHARED = "night-shift:delete-shared-branch";

/** What a step comes back with. */
export type StepOut =
  | { kind: "output"; output: string; fields?: Record<string, unknown>; result?: unknown; note?: string }
  | { kind: "wait"; sec: number; result?: unknown; reason?: string; /** It waits for something another item holds, so its place (Most items at once) goes to an item that can go on. */ yields?: boolean }
  | { kind: "needs"; type: NeedsType; question: string; choices?: string[]; actions?: ProposedAction[]; result?: unknown }
  /** The branch ends here, without following any line (`git-push` with nothing to push). */
  | { kind: "end"; note: string; result?: unknown };

/** Whose question it is: an Ask me step, an AI that couldn't decide, an error, a module function, a returning schedule key. */
export type NeedsType = "ask" | "decide" | "error" | "fn" | "repeat" | "trust";
/** The item state where a cancel keeps its choice ("never"). */
export const CANCEL_STATE = "cancel";
/** Writes under way whose undo is known, kept until their end is: a restart in the middle can still undo them. */
export const WRITING = "$writing";

// ───────────────────────── helpers ─────────────────────────

/** Query keys that only set the order items are taken in. Changing them doesn't change which items match, so they stay out of the scope hash. */
/** "a program" / "3 programs", for the log line about programs stopped in a worktree. */
export const strays = (n: number) => (n === 1 ? "a program" : `${n} programs`);

function fieldSchema(t: FieldType): ZodType {
  if (typeof t === "object") return z.enum(t.enum as [string, ...string[]]);
  switch (t) {
    case "number":
      return z.number();
    case "boolean":
      return z.boolean();
    case "list":
      return z.array(z.string());
    case "object":
      return z.record(z.string(), z.string());
    case "questions":
      // Lenient on purpose: an AI that writes odd questions must not fail the step (askMe tidies them).
      return z.array(z.object({ question: z.string(), options: z.array(z.string()), multiple: z.boolean().optional() })).describe("Questions for the owner, each with 2 to 8 short options to pick from; an empty list when there's nothing to ask.");
    case "any":
    case "text":
    case "url":
    default:
      return z.string();
  }
}

export function writeShape(writes: Record<string, FieldType>): Record<string, ZodType> {
  return Object.fromEntries(Object.entries(writes).map(([k, t]) => [k, fieldSchema(t)]));
}

export const NO_JSON = "it has no JSON object at the end";

/** The fields an agent run's reply ends with, and what it said before them. */
export function readAgentFields(text: string, schema: z.ZodObject): { fields: Record<string, unknown>; before: string } | { problem: string } {
  const end = text.lastIndexOf("}") + 1;
  let problem = NO_JSON;
  // Not by matching braces: a field's text may hold unbalanced ones. The first opening that parses is the whole object.
  for (let i = text.indexOf("{"); i >= 0 && i < end; i = text.indexOf("{", i + 1)) {
    let json: unknown;
    try {
      json = JSON.parse(text.slice(i, end));
    } catch {
      continue;
    }
    const parsed = schema.safeParse(json);
    if (parsed.success) return { fields: parsed.data, before: text.slice(0, i).replace(/```(?:json)?\s*$/i, "").trim() };
    problem = z.prettifyError(parsed.error);
    break;
  }
  return { problem };
}

export interface AskQuestion {
  question: string;
  options: string[];
  multiple?: boolean;
}

/** Where an item's count of your notes is kept: not a step id, as those hold no `$`. */
export const NOTES = "$notes";
/** Where an item's worktrees of other repos are kept (`extra`). */
export const REPOS = "$repos";
export const isTest = (w: WorkRow) => w.test === 1;

/** What an agent build in a git workspace may do by default: read, edit, and look at and commit its work. Never push. */
/** A read-only repo workspace: reading, searching and git commands that only look; Edit and Write reach only its scratch folder. */
export const READ_REPO_TOOLS = ["Read", "Glob", "Grep", "Edit", "Write", "Bash(git status:*)", "Bash(git diff:*)", "Bash(git log:*)", "Bash(git show:*)", "Bash(git blame:*)"];
