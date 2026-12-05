import type { ConnectorConfig, PipelineConfig, WorkerConfig } from "./config.js";

/**
 * Pipeline templates: a starting set of connector, workers and pipeline, filled from a few values
 * and then edited like any other config. Everything a template makes starts with automation off.
 * Templates only suggest a layout; nothing in Night Shift depends on it.
 */

export interface TemplateField {
  name: string;
  label: string;
  required?: boolean;
  default?: string;
  help?: string;
}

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
  build(id: string, values: Record<string, string>): TemplateConfigs;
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
    build(id, v) {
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
      { name: "channels", label: "Channel ids", help: "Comma-separated, e.g. C0123ABCD. Leave empty for @mentions and DMs only." },
      { name: "trigger", label: "What starts work", default: "mentions", help: "mentions, reaction, or all (every message in the channels)." },
      { name: "reaction", label: "Trigger reaction", default: "night-shift", help: "Used when the trigger is reaction." },
    ],
    build(id, v) {
      const name = v.name || "Slack questions to replies";
      const slack = `${id}-slack`;
      const channels = (v.channels ?? "").split(",").map((c) => c.trim()).filter(Boolean);
      const trigger = v.trigger || "mentions";
      const query = { channels, dms: true, ...(trigger === "mentions" ? { mentions: true } : {}), ...(trigger === "reaction" ? { reaction: v.reaction || "night-shift" } : {}) };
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
      { name: "domain", label: "Freshdesk domain", required: true, help: "e.g. acme.freshdesk.com" },
      { name: "name", label: "Name", default: "Helpdesk to replies" },
      { name: "filter", label: "Ticket filter", default: "new_and_my_open", help: "A Freshdesk filter name. Leave empty to use a search instead." },
      { name: "search", label: "Ticket search", help: "Optional Freshdesk query, e.g. status:2 AND tag:'billing'." },
    ],
    build(id, v) {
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
      { name: "repos", label: "Repos", required: true, help: "owner/name, comma-separated. The first is the default repo." },
      { name: "checkouts", label: "Local checkouts", help: "This machine's checkout of each repo, comma-separated in the same order. Builders make worktrees from these." },
      { name: "name", label: "Name", default: "GitHub issues to PRs" },
      { name: "merge", label: "Merging", default: "never", help: "never: a person merges. approve: you approve each merge. auto: merge when GitHub allows it." },
    ],
    build(id, v) {
      const repos = (v.repos ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const paths = (v.checkouts ?? "").split(",").map((s) => s.trim());
      const merge = ["auto", "approve", "never"].includes(v.merge ?? "") ? v.merge! : "never";
      return githubPipeline(id, {
        name: v.name || "GitHub issues to PRs",
        github: { repos: repos.map((repo, i) => ({ repo, default: i === 0, ...(paths[i] ? { path: paths[i] } : {}) })) },
        monitor: { merge },
      });
    },
  },
];

/** What a GitHub issues-to-PRs setup is made from; the template and the Night Shift 1 import fill it. */
export interface GitHubSetup {
  name: string;
  /** The GitHub connector's config. */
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
  const kinds = [
    { type: "code-change", description: "A change to the code for a GitHub issue" },
    { type: "pr-maintenance", description: "Fix an open pull request that conflicts or fails checks" },
  ];
  return {
    connectors: [{ id: gh, name: `${s.name}: GitHub`, type: "github", config: s.github, enabled: true }],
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
