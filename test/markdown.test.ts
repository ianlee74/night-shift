import { describe, expect, it } from "vitest";
import { inlineTokens, parse, plain, tidyAnswer } from "../src/shared/markdown.js";
import { renderBlocks } from "../scripts/site/markdown-html.js";

const p = (text: string) => ({ t: "p", text });
const txt = (text: string) => ({ t: "text", text });

describe("parse", () => {
  it("splits a table off the text before it", () => {
    for (const breaks of [true, false]) {
      expect(parse("Here:\n| a | b |\n|---|---|\n| 1 | 2 |", { breaks })).toEqual([p("Here:"), { t: "table", head: ["a", "b"], rows: [["1", "2"]] }]);
    }
  });
  it("keeps a pipe line without a delimiter row in the paragraph", () => {
    expect(parse("x | y\nz")).toEqual([p("x | y z")]);
  });
  it("reads tables without outer pipes and pads ragged rows", () => {
    expect(parse("a | b\n--- | ---\n1 | 2\n3")).toEqual([{ t: "table", head: ["a", "b"], rows: [["1", "2"]] }, p("3")]);
    expect(parse("a | b\n--- | ---\n1 | x | y\n2 | z")).toEqual([{ t: "table", head: ["a", "b"], rows: [["1", "x"], ["2", "z"]] }]);
    expect(parse("a | b | c\n--- | --- | ---\n1 | 2 | 3 |")).toMatchObject([{ t: "table", rows: [["1", "2", "3"]] }]);
  });
  it("ends a paragraph at a rule", () => {
    for (const r of ["---", "***", "___"]) expect(parse(`Done.\n${r}\nNext`)).toEqual([p("Done."), { t: "hr" }, p("Next")]);
  });
  it("reads indented headings, also straight after text", () => {
    expect(parse("  ## Title\ntext")).toMatchObject([{ t: "h", level: 2, text: "Title" }, p("text")]);
    expect(parse("text\n   ### H")).toMatchObject([p("text"), { t: "h", level: 3 }]);
  });
  it("reads + bullets and task items", () => {
    expect(parse("+ a\n+ b")).toMatchObject([{ t: "list", items: [{ text: "a" }, { text: "b" }] }]);
    const l = parse("- [ ] a\n- [x] b\n- [link](#x)")[0] as { items: { text: string; task?: boolean }[] };
    expect(l.items.map((i) => [i.text, i.task])).toEqual([["a", false], ["b", true], ["[link](#x)", undefined]]);
  });
  it("lets a table or rule under a list item break out of it", () => {
    expect(parse("- item\n  | a | b |\n  |---|---|\n  | 1 | 2 |")).toMatchObject([{ t: "list", items: [{ text: "item", children: [{ t: "table", head: ["a", "b"] }] }] }]);
    expect(parse("- item\n---")).toMatchObject([{ t: "list" }, { t: "hr" }]);
  });
});

describe("inlineTokens", () => {
  const kinds = (s: string) => inlineTokens(s).map((t) => t.t);
  it("reads the emphasis forms", () => {
    for (const [s, k] of [["**b**", "strong"], ["__b__", "strong"], ["*i*", "em"], ["_i_", "em"], ["~~d~~", "del"]] as const) expect(kinds(s)).toEqual([k]);
  });
  it("keeps code literal and underscores in words as text", () => {
    expect(inlineTokens("`a*b*`")).toEqual([{ t: "code", text: "a*b*" }]);
    expect(inlineTokens("``a`b``")).toEqual([{ t: "code", text: "a`b" }]);
    expect(inlineTokens("needs_you")).toEqual([txt("needs_you")]);
    expect(inlineTokens("snake_case_x")).toEqual([txt("snake_case_x")]);
  });
  it("handles escapes, br, nesting and unclosed markers", () => {
    expect(inlineTokens("\\*not em\\*")).toEqual([txt("*not em*")]);
    expect(inlineTokens("a<br>b").map((t) => t.t)).toEqual(["text", "br", "text"]);
    expect(inlineTokens("a<br />b").map((t) => t.t)).toEqual(["text", "br", "text"]);
    expect(inlineTokens("**[x](#y)**")).toEqual([{ t: "strong", children: [{ t: "link", href: "#y", children: [txt("x")] }] }]);
    expect(inlineTokens("**oops")).toEqual([txt("**oops")]);
  });
  it("plain() gives the text", () => {
    expect(plain("needs_you **x** _y_")).toBe("needs_you x y");
    expect(plain("`a` [b](#c) *d*")).toBe("a b d");
  });
});

describe("tidyAnswer", () => {
  it("unwraps a whole-answer markdown fence", () => {
    expect(tidyAnswer("```markdown\n# H\n```")).toBe("# H");
    expect(tidyAnswer("```md\n# H\n\n- a\n```\n")).toBe("# H\n\n- a");
  });
  it("leaves other fences alone", () => {
    expect(tidyAnswer("```ts\ncode\n```")).toBe("```ts\ncode\n```");
    expect(tidyAnswer("Text\n```markdown\n# H\n```")).toBe("Text\n```markdown\n# H\n```");
  });
  it("turns literal \\n into line breaks only when there are no real ones", () => {
    expect(tidyAnswer("# H\\n\\n| a |\\n|---|")).toBe("# H\n\n| a |\n|---|");
    expect(tidyAnswer("use \\n in code\nsecond line")).toBe("use \\n in code\nsecond line");
    expect(tidyAnswer("one \\n only")).toBe("one \\n only");
  });
});

describe("site renderer", () => {
  const o = { link: (h: string) => h };
  it("renders del, keeps word underscores and escapes", () => {
    expect(renderBlocks(parse("~~x~~ a_b_c"), o)).toBe("<p><del>x</del> a_b_c</p>");
    expect(renderBlocks(parse("<script>"), o)).toContain("&lt;script&gt;");
  });
  it("renders task items", () => {
    expect(renderBlocks(parse("- [x] a"), o)).toContain('<input type="checkbox" disabled checked>');
  });
});
