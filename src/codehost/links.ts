/**
 * Links between issues (blocked by, parent…), the same on every code host: what `list_issue_links`,
 * `link_issues` and `unlink_issues` do. Each host says which relations it has (`HostWords.relations`)
 * and how to read, add and remove one (`LinkHost`).
 *
 * A relation says what the other issue (`to`) is to this one (`ref`): with `parent`, `to` is
 * `ref`'s parent. Two-sided ones are written one way only: `blocks` is `blocked_by` from the other side.
 */

/** One link, as `list_issue_links` gives it. Title, state and address are null when the issue can't be read from here. */
export interface IssueLink {
  relation: string;
  ref: string;
  title: string | null;
  state: "open" | "closed" | null;
  url: string | null;
}

/** An issue at one end of a link. */
export interface LinkEnd {
  ref: string;
  url: string;
}

export interface LinkHost<T extends LinkEnd> {
  /** Reads an issue, throwing when it's out of the project's reach or a pull request. */
  issue(ref: string): Promise<T>;
  /** An issue's links: all of them, or only one relation's. */
  links(i: T, relation?: string): Promise<IssueLink[]>;
  /** Adds a link. `relation` is never a key of `OTHER_WAY`. `oldParent` is the parent a `parent` link replaces. */
  add(from: T, relation: string, to: T, oldParent?: T): Promise<void>;
  remove(from: T, relation: string, to: T): Promise<void>;
}

/** Relations written from the other side. */
export const OTHER_WAY: Record<string, string> = { child: "parent", blocks: "blocked_by", duplicated_by: "duplicate_of", tested_by: "tests", affected_by: "affects" };

export interface LinkInput {
  ref: string;
  relation: string;
  to: string;
  replace?: boolean;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export async function listIssueLinks<T extends LinkEnd>(host: LinkHost<T>, ref: string) {
  const i = await host.issue(ref);
  const links = await host.links(i);
  return {
    ref: i.ref,
    url: i.url,
    // A blocker that can't be read counts: better to wait than to start too early.
    blocked: links.some((l) => l.relation === "blocked_by" && l.state !== "closed"),
    links,
  };
}

async function ends<T extends LinkEnd>(host: LinkHost<T>, a: LinkInput) {
  const [ref, to] = await Promise.all([host.issue(a.ref), host.issue(a.to)]);
  if (same(ref.ref, to.ref)) throw new Error(`${ref.ref} can't be linked to itself`);
  const flip = OTHER_WAY[a.relation];
  const side = flip ? { from: to, relation: flip, other: ref } : { from: ref, relation: a.relation, other: to };
  const now = await host.links(side.from, side.relation);
  return { ...side, now, linked: now.some((l) => l.relation === side.relation && same(l.ref, side.other.ref)), base: { ref: ref.ref, url: ref.url, relation: a.relation, to: to.ref } };
}

/** `undo` comes back only when something changed, so a cancel never removes a link that was there before. */
export async function linkIssues<T extends LinkEnd>(host: LinkHost<T>, a: LinkInput) {
  const { from, relation, other, now, linked, base } = await ends(host, a);
  if (linked) return { ...base, changed: false };
  const was = relation === "parent" ? now.find((l) => l.relation === "parent") : undefined;
  if (was && !a.replace) throw new Error(`${from.ref} already has a parent, ${was.ref}: set replace to move it to ${other.ref}`);
  const oldParent = was && (await host.issue(was.ref));
  await host.add(from, relation, other, oldParent);
  const undo = oldParent
    ? { tool: "link_issues", input: { ref: from.ref, relation: "parent", to: oldParent.ref, replace: true }, summary: `Put back ${from.ref}'s parent ${oldParent.ref}` }
    : { tool: "unlink_issues", input: { ref: base.ref, relation: base.relation, to: base.to }, summary: `Remove the ${base.relation} link from ${base.ref} to ${base.to}` };
  return { ...base, changed: true, undo };
}

export async function unlinkIssues<T extends LinkEnd>(host: LinkHost<T>, a: LinkInput) {
  const { from, relation, other, linked, base } = await ends(host, a);
  if (!linked) return { ...base, changed: false };
  await host.remove(from, relation, other);
  return { ...base, changed: true, undo: { tool: "link_issues", input: { ref: base.ref, relation: base.relation, to: base.to }, summary: `Put back the ${base.relation} link from ${base.ref} to ${base.to}` } };
}
