/** Sample pipelines: the types the host, the CLI and the app's wizard share. See samples/README.md. */

export const SAMPLE_TEAMS = ["everyone", "support", "operations", "development"] as const;
export type SampleTeam = (typeof SAMPLE_TEAMS)[number];
export const TEAM_LABEL: Record<SampleTeam, string> = { everyone: "Everyone", support: "Support", operations: "Operations", development: "Software Development" };

export type SampleAccess = "read" | "branch" | "push" | "pr" | "merge";

/** One question a sample asks when it is added. */
export interface SampleInput {
  id: string;
  kind: "connection" | "channel" | "repo" | "checkout" | "folder" | "text";
  label: string;
  help: string;
  optional?: boolean;
  default?: string;
  /** connection: the connection types it may be. */
  types?: string[];
  /** connection: any code host (GitHub, Azure DevOps). */
  codeHost?: boolean;
  /** channel, repo: the connection input it belongs to. */
  connection?: string;
  /** repo: the access the pipeline needs. */
  access?: SampleAccess;
  /** checkout: the repo input it is the checkout of. */
  repo?: string;
}

/** A label or issue type a sample's pipeline needs on the repo it works on. */
export interface SampleCodeHostNeed {
  kind: "label" | "issue-type";
  /** With text-input placeholders filled from their defaults. */
  name: string;
  /** The label of the connection input it is on, e.g. "GitHub connection". */
  connection: string;
  /** What it is for: the declared requirement's description. */
  description: string;
  /** Trigger and step names that use it. */
  usedBy: string[];
  /** The text input it came from, e.g. "Label that starts it". */
  setting?: string;
}

/** What the gallery and the CLI show for a sample (the host's `example.list`). */
export interface SampleInfo {
  id: string;
  title: string;
  /** One short sentence, for lists and cards. */
  summary: string;
  description: string;
  team: SampleTeam;
  order: number;
  /** The sample's version: pipelines made from it remember which one. */
  version: number;
  advanced: boolean;
  needs: string[];
  inputs: SampleInput[];
  yaml: string;
  /** The labels and issue types it needs on the repo. */
  codeHost: SampleCodeHostNeed[];
  /** The group it belongs to (samples/groups/<id>.yaml), if any. */
  group?: string;
  /** Its documentation (samples/docs/<id>.md), as Markdown, if it has any. */
  docs?: string;
}

/** A group of samples that work together: a guide to them, not something added as a whole. */
export interface SampleGroup {
  id: string;
  title: string;
  /** One short sentence, for lists and cards. */
  summary: string;
  description: string;
  team: SampleTeam;
  /** How its pipelines work together, as Markdown. */
  guide: string;
  /** Its samples' ids, in gallery order. */
  members: string[];
  /** Its documentation (samples/docs/<id>.md), as Markdown, if it has any. */
  docs?: string;
}

/** The documentation shown for a pipeline made from a sample (the host's `pipeline.docs`). */
export interface SampleDocsInfo {
  /** The sample or group the documentation is for. */
  id: string;
  title: string;
  /** Markdown. */
  docs: string;
  /** The sample files it covers, for its drawing. */
  yamls: string[];
}

/** What `example.add` says it did (or, in a dry run, would do). */
export interface SampleAdded {
  pipeline: { id: string; name: string; yaml: string };
  problems: { level: "error" | "warning"; message: string; at?: string }[];
  answerErrors: Record<string, string>;
  connectors: string[];
  projectChange: { boundary: "kept" | "added"; repos: { connector: string; repo: string; path?: string }[]; connectors: string[] } | null;
}
