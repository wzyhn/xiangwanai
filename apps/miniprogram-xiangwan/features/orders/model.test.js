"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { projectOrderDetail, projectOrdersPage } = require("./model");

function order(overrides = {}) {
  return {
    order_id: "77777777-7777-4777-8777-777777777777",
    order_version: 3,
    registration_id: "22222222-2222-4222-8222-222222222222",
    series_id: "44444444-4444-4444-8444-444444444444",
    series_title: "AI 课程",
    instance_id: "55555555-5555-4555-8555-555555555555",
    instance_title: "第二期",
    session_id: "11111111-1111-4111-8111-111111111111",
    session_title: "周末场",
    session_start_at: "2026-09-20T02:00:00Z",
    session_end_at: "2026-09-20T04:00:00Z",
    participation_status: "pending_payment",
    reservation_state: "pending_payment",
    reservation_has_active_access: false,
    payment_status: "pending",
    payment_confirmation_pending: false,
    original_price_cents: 9900,
    discount_cents: 1100,
    payable_cents: 8800,
    hold_status: "active",
    hold_expires_at: "2026-09-15T09:10:00Z",
    can_continue_payment: true,
    state: "pending_payment",
    outcome: "pending_payment",
    last_business_at: "2026-09-15T09:00:00Z",
    ...overrides,
  };
}

test("order presentation keeps missing actual payment separate from payable and zero settlement", () => {
  const pending = projectOrderDetail({ order: order() }).order;
  assert.equal(pending.heroTitle, "待付款");
  assert.equal(pending.mainAmountLabel, "应付金额");
  assert.equal(pending.mainAmountText, "¥88.00");
  assert.equal(pending.actualPaidAmountText, "");
  assert.equal(pending.hasPaymentDeadline, true, "active is the server's held-capacity status");
  const zero = projectOrderDetail({
    order: order({
      actual_paid_cents: 0,
      payable_cents: 0,
      payment_status: "settled_zero",
      outcome: "settled_zero",
      state: "paid",
      can_continue_payment: false,
    }),
  }).order;
  assert.equal(zero.mainAmountLabel, "实付金额");
  assert.equal(zero.mainAmountText, "¥0.00");
  assert.equal(zero.payableAmountText, "¥0.00");
  assert.equal(zero.heroTitle, "优惠后零元结算");
});

test("unknown payment presentation takes precedence over a stale pending outcome", () => {
  const unknown = projectOrderDetail({
    order: order({
      payment_status: "unknown",
      payment_confirmation_pending: true,
      can_continue_payment: false,
    }),
  }).order;
  assert.equal(unknown.heroTitle, "支付结果确认中");
  assert.match(unknown.guidanceText, /勿重复付款/);
  assert.equal(unknown.canPay, false);
});

test("a completed partial refund never presents the requested amount as received", () => {
  const refunded = projectOrderDetail({
    order: order({
      state: "refunded",
      outcome: "refunded",
      actual_paid_cents: 8800,
      can_continue_payment: false,
      refund: {
        refund_status: "refunded",
        requested_refund_cents: 8800,
        successful_refund_cents: 4400,
      },
    }),
  }).order;
  assert.equal(refunded.heroTitle, "已部分退款");
  assert.equal(refunded.mainAmountLabel, "已退金额");
  assert.equal(refunded.mainAmountText, "¥44.00");
  assert.equal(refunded.actualPaidAmountText, "¥88.00");
});

test("pending, failed and rejected refund cases keep actual payment as the headline", () => {
  for (const status of ["pending_manual", "processing", "failed", "rejected"]) {
    const projected = projectOrderDetail({
      order: order({
        actual_paid_cents: 8800,
        can_continue_payment: false,
        refund: {
          refund_status: status,
          requested_refund_cents: 4400,
          successful_refund_cents: 0,
        },
      }),
    }).order;
    assert.equal(projected.mainAmountLabel, "实付金额", status);
    assert.equal(projected.mainAmountText, "¥88.00", status);
    assert.equal(projected.refund.requestedRefundText, "¥44.00", status);
    assert.equal(projected.refund.successfulRefundText, "¥0.00", status);
  }
});

test("zero or missing completed refund amounts never claim money was returned", () => {
  for (const amount of [0, null, undefined]) {
    const projected = projectOrderDetail({
      order: order({
        actual_paid_cents: 8800,
        refund: {
          refund_status: "refunded",
          requested_refund_cents: 8800,
          successful_refund_cents: amount,
        },
      }),
    }).order;
    assert.equal(projected.mainAmountLabel, "实付金额");
    assert.equal(projected.mainAmountText, "¥88.00");
  }
});

test("unknown payment remains pending confirmation when the redundant flag is absent", () => {
  const projected = projectOrderDetail({
    order: order({
      payment_status: "unknown",
      payment_confirmation_pending: undefined,
      can_continue_payment: false,
    }),
  }).order;
  assert.equal(projected.paymentConfirmationPending, true);
  assert.match(projected.guidanceText, /勿重复付款/);
});

test("orders page projects payment facts without inventing a payment action", () => {
  const page = projectOrdersPage({
    active_state: "pending_payment",
    items: [order()],
    next_cursor: "next",
    as_of: "2026-09-15T09:00:01Z",
  });

  assert.equal(page.items[0].payableText, "¥88.00");
  assert.equal(page.items[0].title, "第二期");
  assert.equal(page.items[0].sessionTitle, "周末场");
  assert.equal(page.items[0].stateLabel, "待确认");
  assert.match(page.items[0].paymentNotice, /支付入口尚未开放/);
  assert.equal(page.items[0].actualPaidText, "");
  assert.equal(page.nextCursor, "next");
});

test("exact pending Order offers payment only with a server payment capability", () => {
  const raw = { order: order(), as_of: "2026-09-15T09:00:01Z" };
  const gated = projectOrderDetail(raw);
  const enabled = projectOrderDetail(raw, { wechatPaymentAvailable: true });
  assert.equal(gated.order.canPay, false);
  assert.equal(enabled.order.canPay, true);
  assert.equal(enabled.order.orderVersion, 3);
  assert.equal(enabled.order.payableCents, 8800);
  assert.match(enabled.order.paymentNotice, /锁位截止前/);
  assert.equal(
    projectOrderDetail(
      { ...raw, order: order({ payment_status: "unknown", can_continue_payment: false }) },
      { wechatPaymentAvailable: true },
    ).order.canPay,
    false,
  );
});

test("order detail keeps refund and payment as separate authoritative facts", () => {
  const detail = projectOrderDetail({
    order: order({
      participation_status: "cancelled",
      reservation_state: "refunded",
      payment_status: "paid_confirmed",
      payment_confirmation_pending: false,
      actual_paid_cents: 8800,
      paid_at: "2026-09-15T08:30:00Z",
      hold_status: "converted",
      can_continue_payment: false,
      state: "refunded",
      outcome: "refunded",
      refund: {
        refund_status: "refunded",
        reason_code: "user_cancelled",
        requested_refund_cents: 8800,
        successful_refund_cents: 8800,
        resolved_at: "2026-09-15T08:50:00Z",
        updated_at: "2026-09-15T08:50:00Z",
      },
    }),
    as_of: "2026-09-15T09:00:01Z",
  });

  assert.equal(detail.order.paymentStatusLabel, "已支付");
  assert.equal(detail.order.title, "第二期");
  assert.equal(detail.order.sessionTitle, "周末场");
  assert.equal(detail.order.stateLabel, "已退款");
  assert.equal(detail.order.refund.statusLabel, "退款成功");
  assert.equal(detail.order.refund.successfulRefundText, "¥88.00");
});
