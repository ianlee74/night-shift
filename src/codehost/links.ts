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
  /** One issue, or several. */
  to: string | string[];
  replace?: boolean;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export async function listIssueLinks<T extends LinkEnd>(host: LinkHost<T>, ref: string) {
  const i = await host.issue(ref);
  const links = await host.links(i);
  const children = links.filter((l) => l.relation === "child");
  return {
    ref: i.ref,
    url: i.url,
    // A blocker that can't be read counts: better to wait than to start too early.
    blocked: links.some((l) => l.relation === "blocked_by" && l.state !== "closed"),
    // Sub-issues: how many, and how many aren't closed (one that can't be read counts as open).
    children: children.length,
    openChildren: children.filter((l) => l.state !== "closed").length,
    links,
  };
}

/** Both ends of each link asked for, and whether it's there, all read before anything is written. */
async function ends<T extends LinkEnd>(host: LinkHost<T>, a: LinkInput) {
  const ref = await host.issue(a.ref);
  const flip = OTHER_WAY[a.relation];
  const reads = new Map<string, Promise<IssueLink[]>>();
  const linksOf = (i: T, relation: string) => {
    const k = i.ref.toLowerCase();
    if (!reads.has(k)) reads.set(k, host.links(i, relation));
    return reads.get(k)!;
  };
  const tos: T[] = [];
  for (const t of [a.to].flat()) {
    const to = await host.issue(t);
    if (same(ref.ref, to.ref)) throw new Error(`${ref.ref} can't be linked to itself`);
    if (!tos.some((x) => same(x.ref, to.ref))) tos.push(to);
  }
  const links = [];
  for (const to of tos) {
    const side = flip ? { from: to, relation: flip, other: ref } : { from: ref, relation: a.relation, other: to };
    const now = await linksOf(side.from, side.relation);
    links.push({ ...side, to, now, linked: now.some((l) => l.relation === side.relation && same(l.ref, side.other.ref)) });
  }
  return { links, base: { ref: ref.ref, url: ref.url, relation: a.relation, to: tos.map((t) => t.ref) } };
}

/** One change to make: how to make it, how to take it back, and what a cancel calls to do so. */
interface Change {
  to: string;
  apply(): Promise<void>;
  revert(): Promise<void>;
  undo: { tool: string; input: Record<string, unknown>; summary: string };
}

/** Makes every change or none: when one fails, those made before it are taken back. */
async function applyAll(changes: Change[], willUndo?: (h: Change["undo"]) => void) {
  const done: Change[] = [];
  for (const c of changes) {
    try {
      willUndo?.(c.undo);
      await c.apply();
      done.push(c);
    } catch (e) {
      const stuck: string[] = [];
      for (const d of done.reverse()) await d.revert().catch(() => stuck.push(d.to));
      throw new Error(`${c.to}: ${(e as Error).message}${stuck.length ? `. The change already made to the link with ${stuck.join(", ")} couldn't be taken back` : ""}`, { cause: e });
    }
  }
}

const result = <B extends { ref: string }>(base: B, changes: Change[]) => ({
  ...base,
  changed: changes.length > 0,
  /** The issues whose link changed. */
  changedTo: changes.map((c) => c.to),
  ...(changes.length ? { undo: changes.map((c) => c.undo) } : {}),
});

/** `undo` comes back only for what changed, so a cancel never removes a link that was there before. */
export async function linkIssues<T extends LinkEnd>(host: LinkHost<T>, a: LinkInput, willUndo?: (h: Change["undo"]) => void) {
  const { links, base } = await ends(host, a);
  if (a.relation === "parent" && links.length > 1) throw new Error(`An issue has one parent: give one, not ${links.length}`);
  const changes: Change[] = [];
  for (const { from, relation, other, to, now, linked } of links) {
    if (linked) continue;
    const was = relation === "parent" ? now.find((l) => l.relation === "parent") : undefined;
    if (was && !a.replace) throw new Error(`${from.ref} already has a parent, ${was.ref}: set replace to move it to ${other.ref}`);
    const oldParent = was && (await host.issue(was.ref));
    changes.push({
      to: to.ref,
      apply: () => host.add(from, relation, other, oldParent),
      revert: () => (oldParent ? host.add(from, relation, oldParent, other) : host.remove(from, relation, other)),
      undo: oldParent
        ? { tool: "link_issues", input: { ref: from.ref, relation: "parent", to: oldParent.ref, replace: true }, summary: `Put back ${from.ref}'s parent ${oldParent.ref}` }
        : { tool: "unlink_issues", input: { ref: base.ref, relation: base.relation, to: to.ref }, summary: `Remove the ${base.relation} link from ${base.ref} to ${to.ref}` },
    });
  }
  await applyAll(changes, willUndo);
  return result(base, changes);
}

export async function unlinkIssues<T extends LinkEnd>(host: LinkHost<T>, a: LinkInput, willUndo?: (h: Change["undo"]) => void) {
  const { links, base } = await ends(host, a);
  const changes = links
    .filter((l) => l.linked)
    .map(({ from, relation, other, to }): Change => ({
      to: to.ref,
      apply: () => host.remove(from, relation, other),
      revert: () => host.add(from, relation, other),
      undo: { tool: "link_issues", input: { ref: base.ref, relation: base.relation, to: to.ref }, summary: `Put back the ${base.relation} link from ${base.ref} to ${to.ref}` },
    }));
  await applyAll(changes, willUndo);
  return result(base, changes);
}
