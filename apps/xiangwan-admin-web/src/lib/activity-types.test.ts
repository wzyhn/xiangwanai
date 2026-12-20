import assert from "node:assert/strict";
import test from "node:test";
import { validateActivityTypeCatalogue } from "./activity-types.ts";

const course = { code: "course", name: "课程", version: 2, reference_count: 1, series_count: 1 };

test("catalogue preserves server order, custom names and mutation metadata", () => {
  const custom = { ...course, code: "000000000000000000000000000000ab", name: "🤖".repeat(40) };
  const input = [custom, course];
  const result = validateActivityTypeCatalogue(input);
  assert.deepEqual(result, input);
  assert.notEqual(result, input);
  assert.notEqual(result[0], custom);
  assert.deepEqual(validateActivityTypeCatalogue([]), []);
});

test("malformed replacements cannot poison a previously usable catalogue", () => {
  const usable = validateActivityTypeCatalogue([course]);
  for (const invalid of [
    null,
    undefined,
    {},
    "course",
    [null],
    [false],
    [{ ...course, code: "arbitrary" }],
    [course, { ...course, name: "另一个课程" }],
    [{ ...course, name: "   " }],
    [{ ...course, name: 123 }],
    [{ ...course, name: "🤖".repeat(41) }],
  ]) {
    assert.throws(() => validateActivityTypeCatalogue(invalid), /活动类型数据异常/);
    assert.deepEqual(usable, [course]);
  }
});
