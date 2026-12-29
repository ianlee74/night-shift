import type { SampleAccess, SampleCodeHostNeed, SampleInfo, SampleInput } from "../../../shared/samples.js";

/**
 * A sample page's Requirements, as headed lists: what to gather before adding the sample. Pure, so it
 * is tested without the page.
 */
export interface RequirementItem {
  name: string;
  text: string;
  /** The name is a label or issue type: shown as code. */
  code?: boolean;
}
export interface RequirementSection {
  heading: string;
  items: RequirementItem[];
  /** A line under the list. */
  note?: string;
}

const TYPE_NAME: Record<string, string> = { slack: "Slack", github: "GitHub", freshdesk: "Freshdesk", "azure-devops": "Azure DevOps", email: "Email", discord: "Discord" };

const ACCESS_WORDS: Record<SampleAccess, string> = {
  read: "read access",
  branch: "to push branches",
  push: "to push",
  pr: "to push branches and open pull requests",
  merge: "to push, open and merge pull requests",
};

const typeNames = (i: SampleInput) => (i.codeHost ? "GitHub or Azure DevOps" : (i.types ?? []).map((t) => TYPE_NAME[t] ?? t).join(" or "));
const labelOf = (i: SampleInput) => `${i.label}${i.optional ? " (optional)" : ""}`;

/** The lists the Requirements section shows. [] when there is nothing to gather. */
export function requirementSections(sample: Pick<SampleInfo, "inputs" | "codeHost">, aiSteps: string[]): RequirementSection[] {
  const out: RequirementSection[] = [];
  const inputs = sample.inputs;

  const connections: RequirementItem[] = inputs.filter((i) => i.kind === "connection").map((i) => ({ name: `${labelOf(i)} (${typeNames(i)})`, text: i.help }));
  if (aiSteps.length) connections.push({ name: "An AI provider", text: `Its AI steps: ${aiSteps.join(", ")}.` });
  if (connections.length) out.push({ heading: "Connections", items: connections });

  const where: RequirementItem[] = inputs
    .filter((i) => i.kind === "repo" || i.kind === "checkout" || i.kind === "folder" || i.kind === "channel")
    .map((i) => {
      if (i.kind === "repo") return { name: labelOf(i), text: `${i.help} The connection's account needs ${ACCESS_WORDS[i.access ?? "read"]} on it.` };
      if (i.kind === "channel") return { name: labelOf(i), text: i.optional ? i.help : `${i.help} Its bot must be ${inputs.find((c) => c.id === i.connection)?.types?.includes("discord") ? "able to read" : "a member of"} the channel.` };
      return { name: labelOf(i), text: i.help };
    });
  if (where.length) out.push({ heading: "Where it works", items: where });

  const note = "More → Setup… on the pipeline's canvas checks these after it's made and can create the missing labels.";
  for (const [kind, title] of [["label", "Labels on the repo"], ["issue-type", "Issue types"]] as const) {
    const needs = sample.codeHost.filter((n) => n.kind === kind);
    if (!needs.length) continue;
    const connections = [...new Set(needs.map((n) => n.connection))];
    for (const c of connections) {
      const mine = needs.filter((n) => n.connection === c);
      out.push({ heading: connections.length > 1 ? `${title} (${c})` : title, items: mine.map(needItem), ...(kind === "label" ? { note } : {}) });
    }
  }

  const settings = inputs.filter((i) => i.kind === "text" && i.default !== undefined && i.default !== "");
  if (settings.length)
    out.push({
      heading: "Settings with a default",
      items: settings.map((i) => ({ name: labelOf(i), text: `${i.default}. ${i.help}` })),
      note: "Not asked: it starts as the sample has it; change it on the pipeline before you start it.",
    });
  return out;
}

function needItem(n: SampleCodeHostNeed): RequirementItem {
  return { name: n.name, code: true, text: n.setting ? `${n.description} (the default; it's the ${n.setting} setting)` : n.description };
}
