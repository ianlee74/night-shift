/** The Flow page's data (host → renderer): boxes, wiring and live counts. */

export type FlowKind = "connector" | "triage" | "builder" | "outlet" | "monitor";

export interface FlowNode {
  /** `<kind>:<id>`, what edges refer to. */
  key: string;
  id: string;
  kind: FlowKind;
  name: string;
  /** Connector type or worker module. */
  module: string;
  enabled: boolean;
  automation?: boolean;
  grants?: { connector: string; access: "read" | "write" }[];
  accepts?: string[];
  counts: { active: number; needsYou: number; waiting: number; failed: number; done24h: number };
}

export interface FlowEdge {
  from: string;
  to: string;
  kind: "intake" | "route" | "deliver" | "follow";
  label?: string;
  /** Not named by a pipeline; matched by what the next worker accepts. */
  implied?: boolean;
}

/**
 * Work a running pipeline is holding back because the worker for its next step is set to Manual
 * (automation off) or turned off. Items started by hand, running, or waiting on you aren't listed.
 */
export interface FlowHeld {
  pipeline: string;
  /** The worker's id and name. */
  worker: string;
  name: string;
  role: Exclude<FlowKind, "connector">;
  why: "manual" | "off";
  /** The held work items' ids. */
  items: number[];
}

export interface FlowGraph {
  nodes: FlowNode[];
  edges: FlowEdge[];
  pipelines: { id: string; name: string; automation: boolean; triage: string }[];
  totals: { active: number; needsYou: number; failed24h: number; done24h: number };
  /** The same counts as on the nodes, for one pipeline's work only: pipeline id → node key → counts. */
  byPipeline: Record<string, Record<string, FlowNode["counts"]>>;
  held: FlowHeld[];
}
