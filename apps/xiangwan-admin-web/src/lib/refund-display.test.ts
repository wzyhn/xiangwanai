import test from "node:test";
import assert from "node:assert/strict";
import { refundStatusLabel } from "./refund-display.ts";

test("refund presentation distinguishes partial and full success without rounding cents", () => {
  const item = {
    status: "refunded" as const,
    requested_refund_cents: "9007199254740993",
    successful_refund_cents: "9007199254740992",
  };
  assert.equal(refundStatusLabel(item), "已部分退款");
  assert.equal(
    refundStatusLabel({ ...item, successful_refund_cents: item.requested_refund_cents }),
    "已退款",
  );
  assert.equal(
    refundStatusLabel({ ...item, status: "processing", successful_refund_cents: "0" }),
    "处理中",
  );
  assert.equal(
    refundStatusLabel({ ...item, successful_refund_cents: "unknown" }),
    "退款金额待核对",
  );
  for (const amount of ["", "0", "-1", "9007199254740994"])
    assert.equal(refundStatusLabel({ ...item, successful_refund_cents: amount }), "退款金额待核对");
});
