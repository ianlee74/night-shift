import { Work } from "./Work";

/**
 * Verify is the Work screen on its "Your check" filter: each build waiting for the owner opens in
 * the inspector with its checklist, preview, folder, session and chat. Delivered work still being
 * followed up is the "Following up" stage in the same ledger.
 */
export function Verify() {
  return <Work />;
}
