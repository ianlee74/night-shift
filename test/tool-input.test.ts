import { describe, expect, it } from "vitest";
import { choicesWithSaved, isOptional, keepKeys, missingRequired, toolInputView, type JsonSchema } from "../src/shared/form.js";

const schema: JsonSchema = {
  type: "object",
  properties: { text: { type: "string" }, title: { type: "string" }, n: { type: "number", default: 3 } },
  required: ["text", "n"],
};

describe("missingRequired", () => {
  it("lists an empty required field", () => expect(missingRequired(schema, {})).toEqual(["text"]));
  it("counts empty string and null", () => {
    expect(missingRequired(schema, { text: "" })).toEqual(["text"]);
    expect(missingRequired(schema, { text: null })).toEqual(["text"]);
  });
  it("ignores filled, defaulted and optional fields", () => expect(missingRequired(schema, { text: "hi" })).toEqual([]));
  it("has nothing for no schema", () => expect(missingRequired(null, {})).toEqual([]));
});

describe("isOptional", () => {
  it("required without default is not optional", () => expect(isOptional("a", { type: "string" }, true)).toBe(false));
  it("required with default is optional", () => expect(isOptional("a", { type: "string", default: "x" }, true)).toBe(true));
  it("not required is optional", () => expect(isOptional("a", { type: "string" }, false)).toBe(true));
  it("switch, check group and group never", () => {
    expect(isOptional("a", { type: "boolean" }, false)).toBe(false);
    expect(isOptional("a", { type: "array", items: { enum: ["x", "y"] } }, false)).toBe(false);
    expect(isOptional("a", { type: "object", properties: { b: { type: "string" } } }, false)).toBe(false);
  });
});

describe("keepKeys", () => {
  it("keeps only the schema's keys", () => expect(keepKeys(schema, { text: "a", gone: 1 })).toEqual({ text: "a" }));
  it("gives {} for no schema or a non-object", () => {
    expect(keepKeys(null, { a: 1 })).toEqual({});
    expect(keepKeys(schema, "x")).toEqual({});
  });
});

describe("toolInputView", () => {
  const tools = [
    { name: "form", input: schema },
    { name: "empty", input: { type: "object", properties: {} } },
    { name: "open", input: { type: "object", additionalProperties: true } },
    { name: "none", input: null },
  ];
  const v = (tool?: string, extra = {}) => toolInputView({ loading: false, tools, tool, ...extra });
  it("covers every state", () => {
    expect(v(undefined)).toBe("none");
    expect(v("form", { loading: true, tools: null })).toBe("loading");
    expect(v("form", { error: "boom" })).toBe("error");
    expect(v("gone")).toBe("missing");
    expect(v("form")).toBe("form");
    expect(v("empty")).toBe("empty");
    expect(v("open")).toBe("json");
    expect(v("none")).toBe("json");
  });
});

describe("choicesWithSaved", () => {
  const cs = [{ value: "a", label: "A" }];
  it("adds a saved value outside the choices", () => expect(choicesWithSaved(cs, "{{p}}")).toEqual([...cs, { value: "{{p}}", label: "{{p}} (saved)" }]));
  it("leaves the list alone otherwise", () => {
    expect(choicesWithSaved(cs, "a")).toBe(cs);
    expect(choicesWithSaved(cs, undefined)).toBe(cs);
  });
});
