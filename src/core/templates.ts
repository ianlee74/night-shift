import type { ConnectorConfig, PipelineConfig, WorkerConfig } from "./config.js";

/**
 * Pipeline templates: a starting set of connector, workers and pipeline, filled from a few values
 * and then edited like any other config. Everything a template makes starts with automation off.
 * Templates only suggest a layout; nothing in Night Shift depends on it.
 */

/**
 * One value a template asks for. The dialog draws it as a plain box, a choice, a list (one box per
 * entry) or rows of named columns, so nobody types commas or special formats.
 */
export interface TemplateField {
  name: string;
  label: string;
  required?: boolean;
  default?: string;
  help?: string;
  /** "text" (the default), "choice" (from `options`), "list" or "rows" (of `columns`). */
  kind?: "text" | "choice" | "list" | "rows";
  /** value → label, for a choice. */
  options?: Record<string, string>;
  /** For rows: each column's name, label and help. The first is required in each row. */
  columns?: { name: string; label: string; help?: string; example?: string }[];
}

/** What a template is given: text, or for lists and rows, arrays. */
export type TemplateValues = Record<string, unknown>;

/** A list value, also accepting the older comma-separated text (the CLI's `key=a,b`). */
export function listOf(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x ?? "").trim()).filter(Boolean);
  return String(v ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}
const text = (v: unknown) => (typeof v === "string" ? v : v === undefined || v === null ? "" : String(v));

export interface TemplateConfigs {
  connectors: Partial<ConnectorConfig>[];
  workers: Partial<WorkerConfig>[];
  pipelines: Partial<PipelineConfig>[];
}

export interface PipelineTemplate {
  id: string;
  title: string;
  description: string;
  fields: TemplateField[];
  /** `id` prefixes every config it makes, so one template can be used several times. */
  build(id: string, values: TemplateValues): TemplateConfigs;
}

export const TEMPLATES: PipelineTemplate[] = [
  {
    id: "folder-to-documents",
    title: "Folder to documents",
    description:
      "Watches a folder. Triage decides what each new file needs, a document builder writes a document from it, and the file outlet moves the original. Suggested layout: documents go to out/, originals to done/ (both can be changed).",
    fields: [
      { name: "dir", label: "Folder", required: true, help: "The folder to watch." },
      { name: "name", label: "Name", default: "Folder to documents" },
      { name: "outDir", label: "Documents go to", default: "out" },
      { name: "doneDir", label: "Originals move to", default: "done" },
    ],
    build(id, raw) {
      const v = Object.fromEntries(Object.entries(raw).map(([k, x]) => [k, text(x)]));
      const name = v.name || "Folder to documents";
      const out = (v.outDir || "out").replace(/[\\/]+$/, "");
      const done = (v.doneDir || "done").replace(/[\\/]+$/, "");
      const folder = `${id}-folder`;
      const write = [{ connector: folder, access: "write" as const }];
      return {
        connectors: [{ id: folder, name: `${name}: folder`, type: "folder", config: { dir: v.dir }, enabled: true }],
        workers: [
          {
            id: `${id}-triage`,
            name: `${name}: triage`,
            role: "triage",
            module: "generic-triage",
            grants: [{ connector: folder, access: "read" }],
            config: {
              instructions: [
                "Each item is a file that arrived in a folder. Its title is the file's path in the folder.",
                "Decide which kind of work it needs from the kinds listed, and describe the work in a few sentences: what the file is and what the result should be.",
                "Close files that need nothing: empty or nearly empty files, temporary or lock files, and exact duplicates.",
                "Ask only when you can't tell what the file is for.",
              ].join("\n"),
            },
          },
          {
            id: `${id}-builder`,
            name: `${name}: document builder`,
            role: "builder",
            module: "document-builder",
            grants: write,
            accepts: [{ type: "document", description: "Write a document from a file in the folder" }],
            config: {
              instructions: [
                "Read the file this work item is about.",
                `Write a clear Markdown document from it to ${out}/<the file's path without its extension>.md: a one-line summary, then the key points, then any actions or open questions.`,
                "Don't change or move the original file.",
              ].join("\n"),
            },
          },
          {
            id: `${id}-outlet`,
            name: `${name}: file outlet`,
            role: "outlet",
            module: "file-outlet",
            grants: write,
            accepts: [{ type: "document" }],
            config: { steps: [{ do: "move", path: "{path}", to: `${done}/{path}` }] },
          },
        ],
        pipelines: [
          {
            id,
            name,
            // Files the pipeline itself writes or moves aren't new work. A new file at a path already
            // taken in is ignored too (the path is the file's identity); use a new name for new work.
            intake: [{ connector: folder, query: { exclude: [`${out}/**`, `${done}/**`] }, intervalSec: 60 }],
            triage: `${id}-triage`,
            routes: [{ type: "document", builder: `${id}-builder`, outlet: `${id}-outlet` }],
          },
        ],
      };
    },
  },

  {
    id: "slack-questions-to-replies",
    title: "Slack questions to replies",
    description:
      "Watches Slack for questions (in chosen channels, @mentions of the bot, or a trigger reaction). Triage decides what each thread needs, a reply builder drafts an answer, you approve it in Needs you, and it's posted in the thread with a ✅. A ticket monitor sends the work back when the person answers.",
    fields: [
      { name: "name", label: "Name", default: "Slack questions to replies" },
      { name: "channels", label: "Channels", kind: "list", help: "Each channel's name, e.g. #support. Night Shift must be in it (in Slack: /invite @the app's name). Leave empty for @mentions and DMs only." },
      {
        name: "trigger",
        label: "What starts work",
        kind: "choice",
        default: "mentions",
        options: { mentions: "A message that @mentions the bot", reaction: "A trigger reaction on a message", all: "Every message in the channels" },
      },
      { name: "reaction", label: "Trigger reaction", default: "night-shift", help: "The emoji's name without colons. Used when a reaction starts work." },
    ],
    build(id, raw) {
      const channels = listOf(raw.channels);
      const v = Object.fromEntries(Object.entries(raw).map(([k, x]) => [k, text(x)]));
      const name = v.name || "Slack questions to replies";
      const slack = `${id}-slack`;
      const trigger = v.trigger || "mentions";
      const query = { channels, dms: true, ...(trigger === "mentions" ? { mentions: true } : {}), ...(trigger === "reaction" ? { reaction: (v.reaction || "night-shift").replace(/^:|:$/g, "") } : {}) };
      return {
        connectors: [{ id: slack, name: `${name}: Slack`, type: "slack", config: {}, enabled: true }],
        workers: [
          {
            id: `${id}-triage`,
            name: `${name}: triage`,
            role: "triage",
            module: "generic-triage",
            grants: [{ connector: slack, access: "read" }],
            config: {
              instructions: [
                "Each item is a Slack thread: its first message is the question.",
                "If it's a question or request someone could answer in a reply, it's ready: restate what is being asked so the answer can be written without reading Slack again.",
                "Close chatter, thanks, and messages that need no answer.",
                "Ask only when you can't tell what is being asked.",
              ].join("\n"),
            },
          },
          {
            id: `${id}-builder`,
            name: `${name}: reply builder`,
            role: "builder",
            module: "reply-builder",
            grants: [{ connector: slack, access: "read" }],
            accepts: [{ type: "support-reply", description: "Answer a question in Slack" }],
            config: {
              instructions: [
                "Read the whole thread first.",
                "Answer in Slack style: short, friendly and direct. Use bullet points for steps.",
                "If you can't be sure of the answer, say what you'd need to know instead of guessing.",
              ].join("\n"),
            },
          },
          {
            id: `${id}-outlet`,
            name: `${name}: reply outlet`,
            role: "outlet",
            module: "reply-outlet",
            grants: [{ connector: slack, access: "write" }],
            accepts: [{ type: "text-reply" }],
            config: { autoPost: false, slack: { doneReaction: "white_check_mark" } },
          },
          {
            id: `${id}-monitor`,
            name: `${name}: ticket monitor`,
            role: "monitor",
            module: "ticket-monitor",
            grants: [{ connector: slack, access: "read" }],
            accepts: [{ type: "text-reply" }],
            intervalSec: 300,
            config: { waitDays: 3 },
          },
        ],
        pipelines: [
          {
            id,
            name,
            intake: [{ connector: slack, query, intervalSec: 120 }],
            triage: `${id}-triage`,
            routes: [{ type: "support-reply", builder: `${id}-builder`, outlet: `${id}-outlet`, monitor: `${id}-monitor` }],
          },
        ],
      };
    },
  },
  {
    id: "helpdesk-to-replies",
    title: "Helpdesk to replies",
    description:
      "Watches a Freshdesk view. Triage decides what each ticket needs, a reply builder drafts an answer, and the reply outlet adds it to the ticket as a private note for an agent to send. A ticket monitor sends the work back when the customer answers.",
    fields: [
      { name: "domain", label: "Freshdesk address", required: true, help: "Your helpdesk's address, e.g. acme.freshdesk.com" },
      { name: "name", label: "Name", default: "Helpdesk to replies" },
      {
        name: "filter",
        label: "Which tickets",
        kind: "choice",
        default: "new_and_my_open",
        options: { new_and_my_open: "New tickets and my open ones", watching: "Tickets I'm watching", spam: "Spam", deleted: "Deleted" },
        help: "One of Freshdesk's built-in views. A search below replaces it.",
      },
      { name: "search", label: "Or a ticket search", help: "Optional, in Freshdesk's own search words, e.g. status:2 AND tag:'billing'." },
    ],
    build(id, raw) {
      const v = Object.fromEntries(Object.entries(raw).map(([k, x]) => [k, text(x)]));
      const name = v.name || "Helpdesk to replies";
      const fd = `${id}-freshdesk`;
      const query = v.search ? { search: v.search } : { filter: v.filter || "new_and_my_open" };
      return {
        connectors: [{ id: fd, name: `${name}: Freshdesk`, type: "freshdesk", config: { domain: v.domain }, enabled: true }],
        workers: [
          {
            id: `${id}-triage`,
            name: `${name}: triage`,
            role: "triage",
            module: "generic-triage",
            grants: [{ connector: fd, access: "read" }],
            config: {
              instructions: [
                "Each item is a support ticket.",
                "If it needs an answer, it's ready: restate the customer's problem and what they need, so the answer can be written from your description.",
                "Close spam, auto-replies and tickets that need no answer.",
                "Ask only when you can't tell what the customer needs.",
              ].join("\n"),
            },
          },
          {
            id: `${id}-builder`,
            name: `${name}: reply builder`,
            role: "builder",
            module: "reply-builder",
            grants: [{ connector: fd, access: "read" }],
            accepts: [{ type: "support-reply", description: "Answer a support ticket" }],
            config: {
              instructions: [
                "Read the whole ticket and its conversation first.",
                "Answer the question asked, plainly and kindly, in a few short paragraphs at most.",
                "If you can't be sure of the answer, say what you'd need to know instead of guessing.",
                "Don't promise refunds, dates or fixes.",
              ].join("\n"),
            },
          },
          {
            id: `${id}-outlet`,
            name: `${name}: reply outlet`,
            role: "outlet",
            module: "reply-outlet",
            grants: [{ connector: fd, access: "write" }],
            accepts: [{ type: "text-reply" }],
            config: { freshdesk: { as: "note" } },
          },
          {
            id: `${id}-monitor`,
            name: `${name}: ticket monitor`,
            role: "monitor",
            module: "ticket-monitor",
            grants: [{ connector: fd, access: "read" }],
            accepts: [{ type: "text-reply" }],
            intervalSec: 600,
            config: { waitDays: 7 },
          },
        ],
        pipelines: [
          {
            id,
            name,
            intake: [{ connector: fd, query, intervalSec: 300 }],
            triage: `${id}-triage`,
            routes: [{ type: "support-reply", builder: `${id}-builder`, outlet: `${id}-outlet`, monitor: `${id}-monitor` }],
          },
        ],
      };
    },
  },
  {
    id: "github-issues-to-prs",
    title: "GitHub issues to PRs",
    description:
      "Watches GitHub repos. Triage researches each issue waiting for triage, posts a spec and marks it ready (or closes it, or asks). A code builder makes the change in its own git worktree and pushes a branch, the outlet opens the pull request, and the monitor watches its checks and reviews, sends it back on a conflict or failure, and merges it only if you allow that. Open PRs of yours that conflict or fail checks are fixed too. Claims are comment markers, so several machines can share the repos.",
    fields: [
      {
        name: "repos",
        label: "Repos",
        required: true,
        kind: "rows",
        help: "The first repo is the default one. Builders make a worktree from each repo's checkout on this machine.",
        columns: [
          { name: "repo", label: "Repo", help: "owner/name, as in its GitHub address, e.g. octocat/hello-world", example: "octocat/hello-world" },
          { name: "checkout", label: "Checkout on this machine", help: "The folder where you cloned it, e.g. C:\\Code\\hello-world", example: "C:\\Code\\hello-world" },
        ],
      },
      { name: "name", label: "Name", default: "GitHub issues to PRs" },
      {
        name: "merge",
        label: "Merging",
        kind: "choice",
        default: "never",
        options: { never: "Never; a person merges", approve: "Ask me before each merge", auto: "Merge when GitHub allows it" },
      },
    ],
    build(id, v) {
      // Rows of {repo, checkout}; or the older comma-separated repos and checkouts.
      const rows = Array.isArray(v.repos)
        ? (v.repos as { repo?: unknown; checkout?: unknown }[]).map((r) => ({ repo: text(r?.repo).trim(), path: text(r?.checkout).trim() })).filter((r) => r.repo)
        : (() => {
            const paths = text(v.checkouts).split(",").map((s) => s.trim());
            return listOf(v.repos).map((repo, i) => ({ repo, path: paths[i] ?? "" }));
          })();
      const merge = ["auto", "approve", "never"].includes(text(v.merge)) ? text(v.merge) : "never";
      return githubPipeline(id, {
        name: text(v.name) || "GitHub issues to PRs",
        github: { repos: rows.map((r, i) => ({ repo: r.repo, default: i === 0, ...(r.path ? { path: r.path } : {}) })) },
        monitor: { merge },
      });
    },
  },
];

/** What a GitHub issues-to-PRs setup is made from; the template and the Night Shift 1 import fill it. */
export interface GitHubSetup {
  name: string;
  /** The GitHub connector's config. Its `repos` go on the pipeline: the connector is only the sign-in. */
  github: Record<string, unknown>;
  triage?: Record<string, unknown>;
  builder?: Record<string, unknown>;
  outlet?: Record<string, unknown>;
  monitor?: Record<string, unknown>;
  /** Intakes to include; all by default. */
  intake?: { triage?: boolean; ready?: boolean; maintenance?: boolean };
  intervalSec?: number;
}

/** The connector, four workers and pipeline of a GitHub issues-to-PRs setup, all with automation off. */
export function githubPipeline(id: string, s: GitHubSetup): TemplateConfigs {
  const gh = `${id}-github`;
  const ids = { triage: `${id}-triage`, builder: `${id}-builder`, outlet: `${id}-outlet`, monitor: `${id}-monitor` };
  const write = [{ connector: gh, access: "write" as const }];
  const every = s.intervalSec ?? 300;
  const on = { triage: true, ready: true, maintenance: true, ...s.intake };
  const { repos, ...account } = s.github;
  const kinds = [
    { type: "code-change", description: "A change to the code for a GitHub issue" },
    { type: "pr-maintenance", description: "Fix an open pull request that conflicts or fails checks" },
  ];
  return {
    connectors: [{ id: gh, name: `${s.name}: GitHub`, type: "github", config: account, enabled: true }],
    workers: [
      { id: ids.triage, name: `${s.name}: triage`, role: "triage", module: "github-triage", grants: write, config: s.triage ?? {} },
      { id: ids.builder, name: `${s.name}: code builder`, role: "builder", module: "code-builder", grants: write, accepts: kinds, config: s.builder ?? {} },
      { id: ids.outlet, name: `${s.name}: PR outlet`, role: "outlet", module: "pr-outlet", grants: write, accepts: [{ type: "github-pr" }], config: s.outlet ?? {} },
      { id: ids.monitor, name: `${s.name}: PR monitor`, role: "monitor", module: "pr-monitor", grants: write, accepts: [{ type: "github-pr" }], config: s.monitor ?? {} },
    ],
    pipelines: [
      {
        id,
        name: s.name,
        ...(Array.isArray(repos) && repos.length ? { uses: { [gh]: { repos } } } : {}),
        intake: [
          ...(on.triage ? [{ connector: gh, query: { queue: "triage" }, intervalSec: every }] : []),
          ...(on.ready ? [{ connector: gh, query: { queue: "ready" }, intervalSec: every }] : []),
          ...(on.maintenance ? [{ connector: gh, query: { prs: "maintenance" }, intervalSec: every }] : []),
        ],
        triage: ids.triage,
        routes: kinds.map((k) => ({ type: k.type, builder: ids.builder, outlet: ids.outlet, monitor: ids.monitor })),
        // A PR that needs maintenance again (a new conflict or failure) is new work.
        changedItems: "new",
        claim: { method: "comment" },
      },
    ],
  };
}
