import { describe, expect, it } from "vitest";
import { allAnswered, emptyPicks, pick, setOther, toAnswers } from "../src/renderer/pages/work/askAnswers.js";

const qs = [
  { question: "Which db?", options: ["pg", "sqlite"] },
  { question: "Which extras?", options: ["a", "b", "c"], multiple: true },
];

describe("ask answers", () => {
  it("switches a single pick and unpicks on a second click", () => {
    let s = emptyPicks(2);
    s = pick(s, 0, "pg");
    s = pick(s, 0, "sqlite");
    expect(toAnswers(s)[0]).toEqual(["sqlite"]);
    s = pick(s, 0, "sqlite");
    expect(toAnswers(s)[0]).toEqual([]);
  });

  it("toggles a multiple question", () => {
    let s = emptyPicks(2);
    s = pick(s, 1, "a", true);
    s = pick(s, 1, "c", true);
    expect(toAnswers(s)[1]).toEqual(["a", "c"]);
    s = pick(s, 1, "a", true);
    expect(toAnswers(s)[1]).toEqual(["c"]);
  });

  it("takes other text, which replaces a single pick", () => {
    let s = pick(emptyPicks(2), 0, "pg");
    s = setOther(s, 0, "mysql");
    expect(toAnswers(s)[0]).toEqual(["mysql"]);
    s = pick(s, 0, "pg");
    expect(toAnswers(s)[0]).toEqual(["pg"]);
  });

  it("is answered when every question has a pick or other text", () => {
    let s = emptyPicks(2);
    expect(allAnswered(qs, s)).toBe(false);
    s = pick(s, 0, "pg");
    expect(allAnswered(qs, s)).toBe(false);
    s = setOther(s, 1, "  ", true);
    expect(allAnswered(qs, s)).toBe(false);
    s = setOther(s, 1, "x", true);
    expect(allAnswered(qs, s)).toBe(true);
  });
});
