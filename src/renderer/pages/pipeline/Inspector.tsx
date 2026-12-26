/**
 * The selected step's or trigger's settings, its wiring (which step each output goes to) and, in
 * Live mode, its numbers. Every change goes to the page's draft; nothing is saved until Save.
 * Each part is a file in inspector/: one per step kind, and the trigger, sub-pipeline and line.
 */
export type { InspectorCtx } from "./inspector/ctx";
export { EdgeInspector } from "./inspector/Edge";
export { StepInspector } from "./inspector/Step";
export { SubInspector } from "./inspector/Sub";
export { TriggerInspector } from "./inspector/Trigger";
