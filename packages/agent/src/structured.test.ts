/** Structured one-shot answers: finding the object in a reply, and saying exactly where it breaks its schema. */
import { expect, test } from "bun:test";
import { extractJsonObject, schemaViolations } from "./structured";

test("the object is found bare, fenced, or between the model's own words", () => {
  for (const reply of [
    '{"a":{"b":1}}',
    '  {"a":{"b":1}}\n',
    '```json\n{"a":{"b":1}}\n```',
    '```\n{"a":{"b":1}}\n```',
    'Here you go: {"a":{"b":1}} Anything else?',
  ])
    expect(extractJsonObject(reply)).toBe('{"a":{"b":1}}');
  expect(extractJsonObject("{}")).toBe("{}");
  for (const reply of ["", "No.", "{", "}", "[1]"]) expect(() => extractJsonObject(reply)).toThrow("no JSON object");
});

test("each type is told apart, null and lists from objects, whole numbers from others", () => {
  const values = { string: "x", number: 1.5, boolean: false, null: null, array: [], object: {} };
  for (const type of Object.keys(values))
    for (const [actual, other] of Object.entries(values))
      expect(schemaViolations(other, { type })).toEqual(type === actual ? [] : [`$: expected ${type}, got ${actual}`]);
  expect(schemaViolations(2, { type: "integer" })).toEqual([]);
  expect(schemaViolations(2, { type: "number" })).toEqual([]);
  expect(schemaViolations(1.5, { type: "integer" })).toEqual(["$: expected integer, got number"]);
  expect(schemaViolations("2", { type: "integer" })).toEqual(["$: expected integer, got string"]);
});

test("a value outside the choices, a missing or unexpected property and a bad item are each named by their place", () => {
  const schema = {
    type: "object",
    required: ["mood", "tags"],
    additionalProperties: false,
    properties: {
      mood: { enum: ["calm", null] },
      tags: { type: "array", items: { type: "object", required: ["name"], properties: { name: { type: "string" } } } },
    },
  };
  expect(schemaViolations({ mood: null, tags: [{ name: "pond", extra: 1 }] }, schema)).toEqual([]);
  expect(schemaViolations({ mood: "loud", tags: [{ name: "pond" }, {}, { name: 3 }], more: 1 }, schema)).toEqual([
    '$.mood: must be one of ["calm",null]',
    "$.tags[1].name: required property is missing",
    "$.tags[2].name: expected string, got number",
    "$.more: unexpected property",
  ]);
  expect(schemaViolations({}, schema)).toEqual([
    "$.mood: required property is missing",
    "$.tags: required property is missing",
  ]);
  // Open unless it says otherwise, and unknown keywords are let through.
  expect(schemaViolations({ more: 1 }, { type: "object", minProperties: 5 })).toEqual([]);
});

test("a name every object has is a property like any other", () => {
  const schema = { type: "object", required: ["toString"], additionalProperties: false };
  expect(schemaViolations({ constructor: 1 }, schema)).toEqual([
    "$.toString: required property is missing",
    "$.constructor: unexpected property",
  ]);
});
