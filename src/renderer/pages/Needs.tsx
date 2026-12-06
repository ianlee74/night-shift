import { Work } from "./Work";

/**
 * Needs you is the Work screen on its "Needs you" filter: questions, approvals and checks open in
 * the inspector beside the ledger. (Work reads the page id, so this only keeps the old entry point.)
 */
export function Needs() {
  return <Work />;
}
