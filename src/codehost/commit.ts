import { cant } from "../core/step-errors.js";

/** Whether a head is still the commit a step names, by its id or the start of it (true when it names none). */
export function atCommit(head: string, sha: string | undefined): boolean {
  if (!sha) return true;
  // A character or two would match by luck.
  if (!/^[0-9a-f]{7,64}$/i.test(sha)) throw cant(`"${sha}" isn't a commit: give at least its first 7 characters`);
  return head.toLowerCase().startsWith(sha.toLowerCase());
}
