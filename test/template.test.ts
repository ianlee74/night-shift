import { describe, expect, it } from "vitest";
import { templateRefs } from "../src/core/rules.js";
import { insertField, openToken, refsIn } from "../src/renderer/template.js";

const at = (s: string) => openToken(s, s.length);

describe("openToken", () => {
  it("finds an open brace before the caret", () => {
    expect(at("{ti")).toEqual({ start: 0, query: "ti" });
    expect(at("a {data.la")).toEqual({ start: 2, query: "data.la" });
    expect(at("{")).toEqual({ start: 0, query: "" });
  });
  it("ignores a literal {{, a closed field and a space", () => {
    expect(at("{{ti")).toBeNull();
    expect(at("{x} ")).toBeNull();
    expect(at("{a b")).toBeNull();
    expect(at("plain")).toBeNull();
  });
  it("treats a third brace as opening", () => {
    expect(at("{{{ti")).toEqual({ start: 2, query: "ti" });
  });
});

describe("insertField", () => {
  it("replaces the typed fragment and puts the caret after }", () => {
    expect(insertField("Fixed in {br", 12, "branch")).toEqual({ value: "Fixed in {branch}", caret: 17 });
  });
  it("keeps the text after the caret", () => {
    expect(insertField("a {ti and more", 5, "title")).toEqual({ value: "a {title} and more", caret: 9 });
  });
  it("inserts at the caret when nothing is open", () => {
    expect(insertField("ab", 1, "url")).toEqual({ value: "a{url}b", caret: 6 });
  });
});

describe("refsIn", () => {
  it("matches core templateRefs", () => {
    for (const t of ["{title} and {data.labels}", "{{literal}} {a} {a.b}", "none", "{1x} {ok_1}", "{ a } {b"]) expect(refsIn(t)).toEqual(templateRefs(t));
  });
});
