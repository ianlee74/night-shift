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

export interface FlowGraph {
  nodes: FlowNode[];
  edges: FlowEdge[];
  pipelines: { id: string; name: string; automation: boolean; triage: string }[];
  totals: { active: number; needsYou: number; failed24h: number; done24h: number };
}
