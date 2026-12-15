import { describe, expect, it } from "vitest";
import { requirementsScript, type RequirementRow } from "../src/shared/requirements-script.js";

const row = (o: Partial<RequirementRow>): RequirementRow => ({ kind: "label", name: "ready", connector: "gh", host: "github", repo: "o/r", usedBy: ["t"], declared: false, status: "missing", ...o });

describe("requirementsScript", () => {
  it("writes one gh command per missing label, in bash", () => {
    const s = requirementsScript([row({ color: "0e8a16", description: "Build these" }), row({ name: "wip", repo: "o/other" }), row({ name: "there", status: "present" })], "bash");
    expect(s).toBe(["gh label create 'ready' --repo 'o/r' --color '0e8a16' --description 'Build these'", "gh label create 'wip' --repo 'o/other'"].join("\n"));
  });

  it("writes the same in PowerShell", () => {
    expect(requirementsScript([row({ color: "0e8a16", description: "It's for builds" })], "powershell")).toBe("gh label create 'ready' --repo 'o/r' --color '0e8a16' --description 'It''s for builds'");
  });

  it("quotes a hostile name so each shell takes it literally", () => {
    const name = "a'b $(rm -rf ~); `id` $env:X";
    expect(requirementsScript([row({ name })], "bash")).toBe("gh label create 'a'\\''b $(rm -rf ~); `id` $env:X' --repo 'o/r'");
    expect(requirementsScript([row({ name })], "powershell")).toBe("gh label create 'a''b $(rm -rf ~); `id` $env:X' --repo 'o/r'");
    // PowerShell also reads the curly quotes as quotes.
    expect(requirementsScript([row({ name: "a’b" })], "powershell")).toBe("gh label create 'a’’b' --repo 'o/r'");
  });

  it("leaves out a name with a line break, with a comment that can't run anything", () => {
    const s = requirementsScript([row({ name: "bad\nrm -rf ~" })], "bash");
    expect(s.split("\n")).toHaveLength(1);
    expect(s.startsWith("# Label ")).toBe(true);
    expect(s).not.toContain("gh label create");
  });

  it("turns issue types and Azure DevOps tags into comments", () => {
    const s = requirementsScript(
      [
        row({ kind: "issue-type", name: "Bug" }),
        row({ kind: "issue-type", name: "Epic", host: "azure-devops", repo: "p/r" }),
        row({ name: "ready", host: "azure-devops", repo: "p/r", madeOnUse: true }),
      ],
      "bash",
    );
    expect(s.split("\n")).toEqual([
      `# Issue type "Bug" is missing on o/r: add it in the organization's settings.`,
      `# Work item type "Epic" is missing on p/r: add it in the project's process settings.`,
      `# Tag "ready" is made the first time it is put on a work item.`,
    ]);
  });

  it("says so when nothing is missing", () => {
    expect(requirementsScript([], "bash")).toBe("# Nothing to set up.");
    expect(requirementsScript([row({ status: "present" }), row({ status: "unknown" })], "powershell")).toBe("# Nothing to set up.");
  });

  it("gives one line for each repo", () => {
    expect(requirementsScript([row({ repo: "o/a" }), row({ repo: "o/b" })], "bash").split("\n")).toHaveLength(2);
  });
});
