import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { installCompletion, uninstallCompletion, withBlock, withoutBlock } from "../src/cli/profile.js";

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
});
const docs = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ns-docs-"));
  dirs.push(d);
  return d;
};
const ps7 = (d: string) => path.join(d, "PowerShell", "Microsoft.PowerShell_profile.ps1");
const ps5 = (d: string) => path.join(d, "WindowsPowerShell", "Microsoft.PowerShell_profile.ps1");

describe("tab completion in the PowerShell profiles", () => {
  it("creates PowerShell 7's profile, leaves a missing Windows PowerShell one alone, and is idempotent", () => {
    const d = docs();
    expect(installCompletion(d)).toEqual([ps7(d)]);
    expect(fs.existsSync(ps5(d))).toBe(false);
    const once = fs.readFileSync(ps7(d));
    expect(once.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(once.toString("utf8")).toMatch(/Register-ArgumentCompleter -Native -CommandName ns/);
    expect(installCompletion(d)).toEqual([]);
    expect(fs.readFileSync(ps7(d))).toEqual(once);
    expect(uninstallCompletion(d)).toEqual([ps7(d)]);
    expect(fs.existsSync(ps7(d))).toBe(false); // only our block was in it
  });

  it("keeps the owner's own lines and encoding", () => {
    const d = docs();
    fs.mkdirSync(path.dirname(ps5(d)), { recursive: true });
    const mine = "Set-Alias g git\r\nImport-Module posh-git\r\n";
    fs.writeFileSync(ps5(d), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(mine, "utf16le")]));
    expect(installCompletion(d)).toEqual([ps7(d), ps5(d)]);
    const buf = fs.readFileSync(ps5(d));
    expect(buf.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xfe]));
    const text = buf.subarray(2).toString("utf16le");
    expect(text.startsWith(mine)).toBe(true);
    expect(text).toMatch(/ns __complete/);
    uninstallCompletion(d);
    expect(fs.readFileSync(ps5(d)).subarray(2).toString("utf16le")).toBe(mine);
  });

  it("replaces an older block instead of adding a second", () => {
    const old = "a\n\n# >>> Night Shift tab completion (added by the installer; removed on uninstall) >>>\nold\n# <<< Night Shift tab completion <<<\nb\n";
    const next = withBlock(old);
    expect(next.match(/>>> Night Shift/g)).toHaveLength(1);
    expect(next).not.toMatch(/\nold\n/);
    expect(withoutBlock(next)).toBe("a\nb\n");
  });
});
