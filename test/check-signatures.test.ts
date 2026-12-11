import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { signatureProblems } from "../scripts/check-signatures.js";
import { updateFeedProblems } from "../scripts/check-installer.js";

const good = { file: "a.exe", Status: 0, Subject: "CN=Ian Lee, O=Ian Lee, L=Somewhere, C=US", Timestamped: true };

describe("signatureProblems", () => {
  it("passes a valid, timestamped file signed by the publisher", () => {
    expect(signatureProblems([good], "Ian Lee")).toEqual([]);
  });
  it("fails unsigned, tampered, wrong-CN and untimestamped files", () => {
    expect(signatureProblems([{ ...good, Status: 2 }], "Ian Lee")).toHaveLength(1);
    expect(signatureProblems([{ ...good, Status: "NotSigned" }], "Ian Lee")).toHaveLength(1);
    expect(signatureProblems([{ ...good, Status: "HashMismatch" }], "Ian Lee")).toHaveLength(1);
    expect(signatureProblems([good], "Someone Else")).toHaveLength(1);
    expect(signatureProblems([{ ...good, Timestamped: false }], "Ian Lee")).toHaveLength(1);
  });
  it("needs a publisher and files", () => {
    expect(signatureProblems([good], "")).toHaveLength(1);
    expect(signatureProblems([], "Ian Lee")).toHaveLength(1);
  });
});

describe("updateFeedProblems", () => {
  const make = (yml?: string) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "ns-feed-"));
    fs.mkdirSync(path.join(d, "resources"));
    if (yml !== undefined) fs.writeFileSync(path.join(d, "resources", "app-update.yml"), yml);
    return d;
  };
  it("needs app-update.yml with the feed", () => {
    expect(updateFeedProblems(make())).toHaveLength(1);
    expect(updateFeedProblems(make("provider: github\n"))).toHaveLength(1);
    expect(updateFeedProblems(make("provider: github\nowner: a\nrepo: b\n"))).toEqual([]);
  });
  it("needs the publisherName when a publisher is expected", () => {
    const yml = "provider: github\nowner: a\nrepo: b\n";
    expect(updateFeedProblems(make(yml), "Ian Lee")).toHaveLength(1);
    expect(updateFeedProblems(make(`${yml}publisherName:\n  - Ian Lee\n`), "Ian Lee")).toEqual([]);
  });
});
