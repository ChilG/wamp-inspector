import assert from "node:assert/strict";
import { test } from "node:test";
import { formatOverrideJson } from "../src/devtools/panel-override-json-format.js";

test("formats JSON whitespace while preserving exact numbers, strings, and keys", () => {
  const source = String.raw`[ [9007199254740993, 1E+010, -0, "\"[,]: {  }\t\u0061",{}, []], {"2": true, "1": null, "1": false} ]`;
  const expected = String.raw`[
  [
    9007199254740993,
    1E+010,
    -0,
    "\"[,]: {  }\t\u0061",
    {},
    []
  ],
  {
    "2": true,
    "1": null,
    "1": false
  }
]`;
  assert.deepEqual(formatOverrideJson(source), { value: expected });
  assert.deepEqual(formatOverrideJson(expected), { value: expected });
});

test("formats valid draft JSON independently of the override RESULT shape", () => {
  assert.deepEqual(formatOverrideJson(' {\n "field": [  ] } '), {
    value: '{\n  "field": []\n}',
  });
  assert.deepEqual(formatOverrideJson("  null "), { value: "null" });
});

test("reports invalid JSON and enforces limits before editing the draft", () => {
  assert.deepEqual(formatOverrideJson('{"unfinished":'), {
    error: "Enter valid JSON.",
    invalid: true,
  });
  assert.match(formatOverrideJson(" ".repeat(1_048_577)).error, /Edited JSON/);
  const nested = "[".repeat(1_200) + "0" + "]".repeat(1_200);
  assert.match(formatOverrideJson(nested).error, /Formatted JSON/);
});
