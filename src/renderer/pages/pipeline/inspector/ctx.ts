import type { JsonSchema, ModelsByProvider } from "../../../components";
import type { Connector, Edge, FunctionInfo, Live, Pipeline } from "../types";

export interface InspectorCtx {
  pipeline: Pipeline;
  connectors: Connector[];
  functions: FunctionInfo[];
  querySchema(type: string): JsonSchema | null;
  /** What a connector type's items carry in `data`, field → description (from the module's itemData). */
  itemData?(type: string): Record<string, string> | null;
  /** Whether a connector type is a code host (GitHub, Azure DevOps): git workspaces check its repos out. */
  codeHost?(type: string): boolean;
  /** Whether a connector type's checks return every match, so its triggers can notice items leaving and coming back. */
  wholeResults?(type: string): boolean;
  /** Its triggers have the setting for items by people who can't write to the repo. */
  trustGate?(type: string): boolean;
  /** Whether a connector type can hide what an earlier run posted (GitHub: minimize its comments). */
  hideable?(type: string): boolean;
  /** Whether an Ask me can also ask on a connector type's items, and take replies there (GitHub). */
  answerable?(type: string): boolean;
  edit: boolean;
  /** The draft has unsaved changes. */
  dirty?: boolean;
  live: Live | null;
  setEdges(edges: Edge[]): void;
  /** Every AI provider's models (from models.list); null while loading. */
  models?: ModelsByProvider | null;
}

/** A code host connection type (GitHub, Azure DevOps); github counts before the module list loads. */
export const isCodeHost = (ctx: InspectorCtx, type: string) => type === "github" || !!ctx.codeHost?.(type);
