/**
 * What a pipeline needs set up on its code host, as the live check reports it, and the script that
 * makes what is missing. Pure (no imports): the app's window uses it too.
 */

export type RequirementKind = "label" | "issue-type";
export type Host = "github" | "azure-devops";
export type RowStatus = "present" | "missing" | "unknown" | "unresolved";

/** One thing needed on one repo, with what the check found. */
export interface RequirementRow {
  kind: RequirementKind;
  name: string;
  connector: string;
  host: Host;
  /** null: can't tell which repo. */
  repo: string | null;
  color?: string;
  description?: string;
  usedBy: string[];
  declared: boolean;
  status: RowStatus;
  /** Why it couldn't be checked. */
  error?: string;
  /** Azure DevOps tags: a missing one is made when it is first used. */
  madeOnUse?: boolean;
  unresolved?: string;
}

const CONTROL = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]");
const CONTROL_ALL = new RegExp(CONTROL.source, "g");

/** Text that is safe inside a `# comment` line: line breaks and other control characters become spaces. */
const inComment = (s: string) => s.replace(CONTROL_ALL, " ");

/** A value in single quotes for the shell: nothing in it is read as anything but text. */
function quoteFor(shell: "bash" | "powershell", v: string): string {
  // PowerShell reads the curly single quotes as quotes too.
  if (shell === "powershell") return `'${v.replace(/['‘’‚‛]/g, (q) => q + q)}'`;
  return `'${v.replace(/'/g, `'\\''`)}'`;
}

/**
 * The commands that make what is missing, for a shell. GitHub labels get `gh label create`; what the
 * script can't make (issue types, Azure DevOps tags) is a comment.
 */
export function requirementsScript(rows: RequirementRow[], shell: "bash" | "powershell"): string {
  const q = (v: string) => quoteFor(shell, v);
  const lines: string[] = [];
  const seen = new Set<string>();
  const put = (l: string) => {
    if (!seen.has(l)) (seen.add(l), lines.push(l));
  };
  for (const r of rows) {
    if (r.status !== "missing") continue;
    const where = r.repo ? inComment(r.repo) : "its repo";
    const name = inComment(r.name);
    if (r.kind === "issue-type") {
      if (r.host === "azure-devops") put(`# Work item type "${name}" is missing on ${where}: add it in the project's process settings.`);
      else put(`# Issue type "${name}" is missing on ${where}: add it in the organization's settings.`);
      continue;
    }
    if (r.host === "azure-devops") {
      put(`# Tag "${name}" is made the first time it is put on a work item.`);
      continue;
    }
    if (!r.repo) continue;
    if (CONTROL.test(r.name) || CONTROL.test(r.repo) || r.name.startsWith("-")) {
      put(`# Label "${name}" on ${where} is left out: its name has a line break, a control character or a leading dash, and GitHub rejects it.`);
      continue;
    }
    const parts = ["gh label create", q(r.name), "--repo", q(r.repo)];
    if (r.color) parts.push("--color", q(r.color));
    if (r.description && !CONTROL.test(r.description)) parts.push("--description", q(r.description));
    put(parts.join(" "));
  }
  return lines.length ? lines.join("\n") : "# Nothing to set up.";
}
