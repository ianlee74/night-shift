import type { Choice } from "../../components";
import type { Role } from "./model";

/** The configs the Pipelines pages read and write (the engine's own shapes, as far as the pages use them). */

export interface Intake {
  connector: string;
  query?: unknown;
  intervalSec: number;
}
export interface Route {
  type: string;
  target?: string;
  description?: string;
  builder?: string;
  outlet?: string;
  monitor?: string;
}
/** A notice. With `worker` it belongs to one step; `from` narrows it to the stage the work came from. */
export interface Notify {
  on: string[];
  connector: string;
  tool: string;
  input?: Record<string, unknown>;
  worker?: string;
  from?: string[];
}
export interface Pipeline {
  id: string;
  name: string;
  automation: boolean;
  intake: Intake[];
  triage: string;
  routes: Route[];
  retries: number[];
  changedItems?: "ignore" | "new" | "append";
  notify: Notify[];
  models?: Record<string, Choice[]>;
  claim?: { method: string };
  expected: Record<string, number | "auto">;
  itemBudgetUsd?: number;
  /** The project it belongs to (a project id); none when left out. */
  project?: string;
  /** What it uses of a connector, by connector id (for GitHub: its repos). */
  uses?: Record<string, unknown>;
}
export type { Role } from "./model";
export interface Worker {
  id: string;
  name: string;
  role: Role;
  module: string;
  enabled: boolean;
  automation: boolean;
  accepts: { type: string; target?: string }[];
  grants: { connector: string; access: "read" | "write" }[];
  cap: number;
  intervalSec: number;
  /** The project it belongs to; left out for a worker every project shares. */
  project?: string;
}
export interface Connector {
  id: string;
  name: string;
  type: string;
}
/** A connector that can carry notices (`notifications.channels`). */
export interface Channel {
  id: string;
  name: string;
  type: string;
}

export const ROLE_LABEL: Record<Role, string> = { triage: "Triage", builder: "Builder", outlet: "Outlet", monitor: "Monitor" };
export const ROLE_DOES: Record<Role, string> = {
  triage: "reads each new item and decides what kind of work it is",
  builder: "does the work",
  outlet: "delivers the result",
  monitor: "follows up on delivered work",
};

/** The workers a pipeline names: its triage and each route's builder, outlet and monitor. */
export function namedWorkers(p: Pipeline): string[] {
  return [...new Set([p.triage, ...p.routes.flatMap((r) => [r.builder, r.outlet, r.monitor])].filter((x): x is string => !!x))];
}
