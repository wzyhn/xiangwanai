"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createMyCouponsPageDefinition, mergeCoupons } = require("./index");

const COUPON_ID = "88888888-8888-4888-8888-888888888888";
const ORDER_ID = "77777777-7777-4777-8777-777777777777";

// Real pages always have an authenticated owner; API fixtures keep that
// boundary active rather than bypassing it when the runtime is omitted.
test.beforeEach(() => {
  global.getApp = () => ({
    globalData: { principalId: "11111111-1111-4111-8111-111111111111" },
    weconqAuth: { hasValidSession: () => true },
  });
});
test.afterEach(() => {
  delete global.getApp;
});

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function attachPageRuntime(page) {
  page.data = { ...page.data };
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };
}

function coupon(overrides = {}) {
  return {
    coupon_id: COUPON_ID,
    face_value_cents: 1000,
    minimum_order_cents: 5000,
    valid_from: "2026-09-01T00:00:00Z",
    expires_at: "2026-12-01T00:00:00Z",
    grant_kind: "initial_guest",
    applicability: { scope_type: "activity_type", activity_type: "ai_roundtable" },
    state: "available",
    usable: true,
    correction_required: false,
    ...overrides,
  };
}

function heldCoupon() {
  return coupon({
    state: "held",
    usable: false,
    active_order_id: ORDER_ID,
    active_registration_id: "22222222-2222-4222-8222-222222222222",
  });
}

function orderTap(overrides = {}) {
  return { currentTarget: { dataset: { couponId: COUPON_ID, orderId: ORDER_ID, ...overrides } } };
}

test("My Coupons waits for session hydration without triggering login", async (t) => {
  let resolveRuntime;
  let calls = 0;
  const app = {
    globalData: { principalId: "11111111-1111-4111-8111-111111111111" },
    runtimeReady: new Promise((resolve) => {
      resolveRuntime = resolve;
    }),
    weconqAuth: { hasValidSession: () => true },
  };
  global.getApp = () => app;
  t.after(() => delete global.getApp);
  const page = createMyCouponsPageDefinition({
    async getMyCoupons() {
      calls += 1;
      return { active_state: "all", items: [], as_of: "2026-09-15T09:00:00Z" };
    },
  });
  attachPageRuntime(page);
  page.onLoad();
  page.onShow();
  assert.equal(calls, 0);

  resolveRuntime(true);
  await flush();
  await flush();

  assert.equal(calls, 1);
  assert.equal(page.data.needsLogin, false);
  assert.equal(page.data.emptyMessage, "当前分类还没有优惠券");
});

test("My Coupons changes authoritative state filter and opens its held Order", async (t) => {
  const calls = [];
  const navigations = [];
  global.wx = { navigateTo: ({ url }) => navigations.push(url) };
  t.after(() => delete global.wx);
  const page = createMyCouponsPageDefinition({
    async getMyCoupons(filter) {
      calls.push(filter);
      return {
        active_state: filter.state,
        items: filter.state === "held" ? [heldCoupon()] : [],
        as_of: "2026-09-15T09:00:00Z",
      };
    },
  });
  attachPageRuntime(page);
  page._active = true;

  page.selectState({ currentTarget: { dataset: { value: "held" } } });
  await flush();
  page.openOrder(orderTap());

  assert.equal(calls[0].state, "held");
  assert.equal(page.data.items[0].activeOrderId, ORDER_ID);
  assert.equal(navigations[0], `/pages/order-detail/index?order_id=${ORDER_ID}`);
});

test("a failed coupon tab read cannot retain or paginate the prior filter", async (t) => {
  const calls = [];
  global.wx = { navigateTo: () => assert.fail("a previous filter's order was opened") };
  t.after(() => delete global.wx);
  const page = createMyCouponsPageDefinition({
    async getMyCoupons(filter) {
      calls.push(filter);
      if (filter.state === "expired") throw new Error("unavailable");
      return {
        active_state: filter.state,
        items: [heldCoupon()],
        next_cursor: "all-cursor",
        as_of: "2026-09-15T09:00:00Z",
      };
    },
  });
  attachPageRuntime(page);
  page.onLoad();
  await page.loadCoupons(false);
  assert.equal(page.data.items.length, 1);
  assert.equal(page.data.nextCursor, "all-cursor");

  page.selectState({ detail: { value: "expired" } });
  assert.deepEqual(page.data.items, []);
  assert.equal(page.data.asOf, "");
  await flush();
  assert.match(page.data.errorMessage, /加载失败/);
  assert.equal(page.data.nextCursor, "");
  page.onReachBottom();
  page.openOrder(orderTap());

  assert.deepEqual(
    calls.map(({ state, cursor }) => [state, cursor]),
    [
      ["all", ""],
      ["expired", ""],
    ],
  );
});

test("opening a coupon order requires the exact row and its current principal and generation", async (t) => {
  const navigations = [];
  const owner = { principalId: "11111111-1111-4111-8111-111111111111", generation: 1 };
  global.getApp = () => ({
    weconqAuth: { hasValidSession: () => true },
    getXiangwanAuthBinding: () => owner,
  });
  global.wx = { navigateTo: ({ url }) => navigations.push(url) };
  t.after(() => delete global.wx);
  const page = createMyCouponsPageDefinition({
    getMyCoupons: async () => ({ items: [heldCoupon()], next_cursor: "owned" }),
  });
  attachPageRuntime(page);
  page.onLoad();
  await page.loadCoupons(false);
  page.openOrder(orderTap({ couponId: "another-coupon" }));
  page.openOrder(orderTap({ orderId: "previous-order" }));
  assert.deepEqual(navigations, []);

  owner.generation += 1;
  page.openOrder(orderTap());
  assert.deepEqual(page.data.items, []);
  assert.equal(page.data.nextCursor, "");
  assert.deepEqual(navigations, []);

  await page.loadCoupons(false);
  owner.principalId = "33333333-3333-4333-8333-333333333333";
  page.openOrder(orderTap());
  assert.deepEqual(page.data.items, []);
  assert.deepEqual(navigations, []);
});

test("only the latest coupon read stops pull-down refresh", async (t) => {
  const pending = [];
  let stops = 0;
  global.wx = { stopPullDownRefresh: () => stops++ };
  t.after(() => delete global.wx);
  const page = createMyCouponsPageDefinition({
    getMyCoupons: () => new Promise((resolve) => pending.push(resolve)),
  });
  attachPageRuntime(page);
  page.onLoad();
  const first = page.onPullDownRefresh();
  const latest = page.onPullDownRefresh();
  pending[0]({ items: [] });
  await first;
  assert.equal(stops, 0);
  assert.equal(page.data.loading, true);
  pending[1]({ items: [coupon()] });
  await latest;
  assert.equal(stops, 1);
  assert.equal(page.data.items.length, 1);
});

test("My Coupons pagination merge is stable by exact Coupon", () => {
  assert.deepEqual(
    mergeCoupons(
      [{ couponId: "one", state: "available" }],
      [{ couponId: "one", state: "expired" }, { couponId: "two" }],
    ),
    [{ couponId: "one", state: "available" }, { couponId: "two" }],
  );
});
