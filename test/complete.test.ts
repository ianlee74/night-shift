import { describe, expect, it } from "vitest";
import { commandTree, complete, idKind } from "../src/cli/complete.js";

/** PowerShell tab completion: command words from the help text, ids from the app. */

const HELP = `Usage: ns <command>

  status                         Health
  work retry|cancel <id>
  pipeline|worker list
  pipeline|worker show <id>
  worker prompt <id> [--history]
  secret list [scope] | secret delete <scope> <id> <name>
  mcp-bridge                     Internal

Exit codes: 0 ok`;

describe("tab completion", () => {
  it("builds the word tree from the help text", () => {
    const t = commandTree(HELP);
    expect([...t.get("")!].sort()).toEqual(["mcp-bridge", "pipeline", "secret", "status", "work", "worker"]);
    expect([...t.get("worker")!].sort()).toEqual(["list", "prompt", "show"]);
    expect([...t.get("secret")!].sort()).toEqual(["delete", "list"]);
    expect(t.get("Exit")).toBeUndefined();
  });

  it("knows where an id goes", () => {
    expect(idKind(["worker", "show"])).toBe("worker");
    expect(idKind(["worker", "list"])).toBeNull();
    expect(idKind(["work", "retry"])).toBe("work");
    expect(idKind(["worker"])).toBeNull();
    expect(idKind(["status", "x"])).toBeNull();
  });

  it("completes words and ids by prefix, and ignores flags and an app that isn't running", async () => {
    const ids = async (k: string) => (k === "worker" ? ["writer", "triage"] : []);
    expect(await complete(HELP, [], "w", ids)).toEqual(["work", "worker"]);
    expect(await complete(HELP, [], "", ids)).not.toContain("mcp-bridge");
    expect(await complete(HELP, ["worker", "show"], "", ids)).toEqual(["triage", "writer"]);
    expect(await complete(HELP, ["--json", "worker", "show"], "wr", ids)).toEqual(["writer"]);
    expect(await complete(HELP, ["worker", "show"], "", async () => Promise.reject(new Error("not running")))).toEqual([]);
  });
});
