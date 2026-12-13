import { describe, expect, it } from "vitest";
import { commandTree, complete, idKind } from "../src/cli/complete.js";

/** PowerShell tab completion: command words from the help text, ids from the app. */

const HELP = `Usage: ns <command>

  status                         Health
  work retry|cancel <id>
  pipeline|preset list
  pipeline|preset show <id>
  preset place <id> [--history]
  secret list [scope] | secret delete <scope> <id> <name>
  mcp-bridge                     Internal
  run [pipeline…] [--only] [--detach]
                                 Runs pipelines headless
  pipeline focus <id>… | --clear   Runs only these

Exit codes: 0 ok`;

describe("tab completion", () => {
  it("builds the word tree from the help text", () => {
    const t = commandTree(HELP);
    expect([...t.get("")!].sort()).toEqual(["mcp-bridge", "pipeline", "preset", "run", "secret", "status", "work"]);
    expect([...t.get("preset")!].sort()).toEqual(["list", "place", "show"]);
    expect([...t.get("secret")!].sort()).toEqual(["delete", "list"]);
    expect(t.get("Exit")).toBeUndefined();
  });

  it("knows where an id goes", () => {
    expect(idKind(["preset", "show"])).toBe("preset");
    expect(idKind(["preset", "list"])).toBeNull();
    expect(idKind(["project", "show"])).toBe("project");
    expect(idKind(["work", "retry"])).toBe("work");
    expect(idKind(["preset"])).toBeNull();
    expect(idKind(["status", "x"])).toBeNull();
  });

  it("completes words and ids by prefix, and ignores flags and an app that isn't running", async () => {
    const ids = async (k: string) => (k === "preset" ? ["writer", "triage"] : []);
    expect(await complete(HELP, [], "p", ids)).toEqual(["pipeline", "preset"]);
    expect(await complete(HELP, [], "", ids)).not.toContain("mcp-bridge");
    expect(await complete(HELP, ["preset", "show"], "", ids)).toEqual(["triage", "writer"]);
    expect(await complete(HELP, ["--json", "preset", "show"], "wr", ids)).toEqual(["writer"]);
    expect(await complete(HELP, ["preset", "show"], "", async () => Promise.reject(new Error("not running")))).toEqual([]);
    const pipes = async (k: string) => (k === "pipeline" ? ["a", "b"] : []);
    expect(await complete(HELP, ["run"], "", pipes)).toEqual(["a", "b"]);
    expect(await complete(HELP, ["run", "a"], "", pipes)).toEqual(["a", "b"]);
    expect(await complete(HELP, ["run", "--only", "a"], "b", pipes)).toEqual(["b"]);
    expect(await complete(HELP, ["pipeline", "focus"], "", pipes)).toEqual(["a", "b"]);
  });
});
