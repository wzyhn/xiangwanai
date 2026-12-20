import assert from "node:assert/strict";
import test from "node:test";
import { centsToYuan, formatCentsAsYuan, yuanToCents } from "./money.ts";

test("refund cents retain precision beyond JavaScript's safe integer", () => {
  assert.equal(formatCentsAsYuan("9007199254740993"), "¥90071992547409.93");
  assert.equal(formatCentsAsYuan("0"), "¥0.00");
  assert.equal(formatCentsAsYuan("12.5"), "金额待核对");
});

test("editor yuan conversion keeps cents exact and rejects hidden precision", () => {
  assert.equal(yuanToCents("9.90"), 990);
  assert.equal(yuanToCents("0.29"), 29);
  assert.equal(yuanToCents(" 9.9 "), 990);
  assert.equal(centsToYuan(990), "9.90");
  for (const value of ["", "-1", "1e2", "9.999", "NaN", "900719925474099.99"])
    assert.equal(yuanToCents(value), null);
});
