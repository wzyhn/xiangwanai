"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createOrderDetailPageDefinition } = require("./index");

const ORDER_ID = "77777777-7777-4777-8777-777777777777";
const REGISTRATION_ID = "22222222-2222-4222-8222-222222222222";
const PRINCIPAL_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OPERATION_ID = "33333333-3333-4333-8333-333333333333";

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

test("order detail authenticates and reads the exact Order", async (t) => {
  const calls = [];
  global.getApp = () => ({
    async ensureAuthenticated() {
      calls.push("login");
    },
  });
  t.after(() => delete global.getApp);
  const page = createOrderDetailPageDefinition({
    async getMyOrderDetail(id) {
      calls.push(id);
      return {
        order: {
          order_id: id,
          registration_id: REGISTRATION_ID,
          state: "closed",
          outcome: "closed_unpaid",
        },
        as_of: "2026-09-15T09:00:00Z",
      };
    },
  });
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };
  page.onLoad({ order_id: ORDER_ID });
  await flush();
  await flush();

  assert.deepEqual(calls, ["login", ORDER_ID]);
  assert.equal(page.data.detail.order.orderId, ORDER_ID);
  assert.equal(page.data.loading, false);
});

test("order detail rejects invalid identity before authentication", async (t) => {
  let calls = 0;
  global.getApp = () => ({
    async ensureAuthenticated() {
      calls += 1;
    },
  });
  t.after(() => delete global.getApp);
  const page = createOrderDetailPageDefinition();
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };
  page.onLoad({ order_id: "bad" });
  await flush();
  assert.equal(calls, 0);
  assert.match(page.data.errorMessage, /订单 无效/);
});

test("order detail opens the related Registration for cancellation eligibility", async (t) => {
  const navigations = [];
  global.wx = {
    navigateTo(options) {
      navigations.push(options);
    },
  };
  t.after(() => delete global.wx);
  const page = createOrderDetailPageDefinition();
  page.data.detail = {
    order: { registrationId: REGISTRATION_ID },
  };

  page.openRegistration();

  assert.deepEqual(navigations, [
    {
      url: `/pages/registration-detail/index?registration_id=${REGISTRATION_ID}`,
    },
  ]);
});

function paymentHarness(t, overrides = {}) {
  const values = new Map();
  const calls = [];
  const binding = { principalId: PRINCIPAL_ID, generation: 1 };
  global.getApp = () => ({
    async ensureAuthenticated() {},
    getXiangwanAuthBinding() {
      return { ...binding };
    },
  });
  global.wx = {
    getStorageSync(key) {
      return values.get(key) || "";
    },
    setStorageSync(key, value) {
      values.set(key, value);
    },
    removeStorageSync(key) {
      values.delete(key);
    },
    requestPayment({ fail }) {
      calls.push("wx.payment");
      fail({ errMsg: "cancel" });
    },
  };
  t.after(() => {
    delete global.getApp;
    delete global.wx;
  });
  let paid = false;
  const api = {
    newIdempotencyKey: () => OPERATION_ID,
    async getPublicPolicies() {
      return { capabilities: { wechat_payment_available: true } };
    },
    async getMyOrderDetail() {
      return {
        order: {
          order_id: ORDER_ID,
          registration_id: REGISTRATION_ID,
          order_version: paid ? 3 : 2,
          payable_cents: 8800,
          can_continue_payment: !paid,
          payment_status: paid ? "paid_confirmed" : "pending",
          payment_confirmation_pending: false,
          state: paid ? "paid" : "pending_payment",
          outcome: paid ? "paid_confirmed" : "pending_payment",
        },
        as_of: "2026-09-15T09:00:00Z",
      };
    },
    async createWeChatPrepayAttempt(orderId, orderVersion, payableCents, key) {
      calls.push({ orderId, orderVersion, payableCents, key });
      return {
        attempt_status: "ready",
        next_action: "invoke_wechat_payment",
        payment_parameters: {
          timeStamp: "1789290000",
          nonceStr: "nonce",
          package: "prepay_id=abc",
          signType: "RSA",
          paySign: "signed",
        },
      };
    },
    async queryWeChatPayment() {
      calls.push("query");
      paid = true;
      return {
        payment_status: "paid_confirmed",
        query_status: "converged",
        next_action: "payment_confirmed",
      };
    },
    ...overrides,
  };
  const page = createOrderDetailPageDefinition(api);
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };
  return { page, calls, values, binding };
}

test("WeChat cancel callback still queries server and only server confirmation settles the Order", async (t) => {
  const { page, calls, values } = paymentHarness(t);
  page.onLoad({ order_id: ORDER_ID });
  await flush();
  await flush();
  assert.equal(page.data.detail.order.canPay, true);
  await page.startPayment();
  assert.deepEqual(calls, [
    { orderId: ORDER_ID, orderVersion: 2, payableCents: 8800, key: OPERATION_ID },
    "wx.payment",
    "query",
  ]);
  assert.equal(page.data.detail.order.paymentStatus, "paid_confirmed");
  assert.match(page.data.paymentMessage, /服务端确认/);
  assert.equal(values.size, 0);
});

test("WeChat invocation failure still queries server and does not invent a failed payment", async (t) => {
  const { page, calls } = paymentHarness(t);
  global.wx.requestPayment = ({ fail }) => {
    calls.push("wx.payment.failure");
    fail({ errMsg: "requestPayment:fail parameter error", errCode: -1 });
  };
  page.onLoad({ order_id: ORDER_ID });
  await flush();
  await flush();

  await page.startPayment();

  assert.deepEqual(calls, [
    { orderId: ORDER_ID, orderVersion: 2, payableCents: 8800, key: OPERATION_ID },
    "wx.payment.failure",
    "query",
  ]);
  assert.equal(page.data.paymentNeedsQuery, false);
  assert.match(page.data.paymentMessage, /服务端确认/);
});

test("an SDK call without a callback stops blocking the page and checks the order", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { page, calls } = paymentHarness(t);
  global.wx.requestPayment = () => calls.push("wx.payment");
  page.onLoad({ order_id: ORDER_ID });
  await flush();
  const payment = page.startPayment();
  await flush();
  assert.equal(page.data.paymentBusy, true);
  assert.equal(calls.includes("query"), false);
  t.mock.timers.tick(600000);
  await payment;
  assert.equal(calls.includes("query"), true);
  assert.equal(page.data.paymentBusy, false);
  assert.equal(page.data.detail.order.paymentStatus, "paid_confirmed");
});

test("unknown prepay write retains the exact operation key for replay", async (t) => {
  const keys = [];
  let attempt = 0;
  const { page, values } = paymentHarness(t, {
    async createWeChatPrepayAttempt(_orderId, _version, _cents, key) {
      keys.push(key);
      attempt += 1;
      if (attempt === 1) throw new Error("request:fail timeout");
      return { attempt_status: "in_progress", next_action: "payment_confirmation_pending" };
    },
    async queryWeChatPayment() {
      const error = new Error("no queryable attempt");
      error.statusCode = 409;
      throw error;
    },
  });
  page.onLoad({ order_id: ORDER_ID });
  await flush();
  await flush();
  await page.startPayment();
  assert.equal(values.size, 1);
  assert.equal(page.data.paymentNeedsQuery, true);
  assert.equal(page.data.prepayRetryAvailable, true);
  page.onHide();
  page.onShow();
  await flush();
  assert.equal(page.data.prepayRetryAvailable, true);
  await page.startPayment();
  assert.deepEqual(keys, [OPERATION_ID, OPERATION_ID]);
  assert.match(page.data.paymentMessage, /支付请求仍在确认中/);
});

test("a query conflict after the cashier may have opened never authorizes another invocation", async (t) => {
  const { page, calls, values } = paymentHarness(t, {
    async queryWeChatPayment() {
      calls.push("query");
      throw Object.assign(new Error("payment confirmation requires retry"), { statusCode: 409 });
    },
  });
  page.onLoad({ order_id: ORDER_ID });
  await flush();
  await page.startPayment();
  assert.equal([...values.values()][0].may_have_opened_cashier, true);
  assert.equal(page.data.prepayRetryAvailable, false);
  await page.startPayment();

  assert.equal(calls.filter((value) => value === "wx.payment").length, 1);
  assert.equal(calls.filter((value) => typeof value === "object").length, 1);
  assert.equal(page.data.paymentNeedsQuery, true);
});

test("provider USERPAYING never reopens the same prepay sheet", async (t) => {
  const { page, calls } = paymentHarness(t, {
    async queryWeChatPayment() {
      calls.push("query");
      return {
        payment_status: "pending",
        query_status: "pending",
        retry_payment_allowed: false,
        next_action: "retry_payment_query",
      };
    },
  });
  page.onLoad({ order_id: ORDER_ID });
  await flush();
  await flush();
  await page.startPayment();
  await page.startPayment();
  assert.equal(calls.filter((value) => value === "wx.payment").length, 1);
  assert.equal(calls.filter((value) => typeof value === "object").length, 1);
  assert.match(page.data.paymentMessage, /请勿重复付款/);
});

test("verified NOTPAY replays the original prepay key after an explicit retry", async (t) => {
  const { page, calls, values } = paymentHarness(t, {
    async queryWeChatPayment() {
      calls.push("query");
      return {
        payment_status: "pending",
        query_status: "pending",
        retry_payment_allowed: true,
        next_action: "retry_payment_query",
      };
    },
  });
  page.onLoad({ order_id: ORDER_ID });
  await flush();
  await flush();
  await page.startPayment();
  assert.equal(
    page.data.paymentNeedsQuery,
    false,
    "a fresh NOTPAY must restore the payment button",
  );
  await page.startPayment();
  assert.equal(calls.filter((value) => value === "wx.payment").length, 2);
  assert.equal(calls.filter((value) => value === "query").length, 2);
  assert.deepEqual(
    calls.filter((value) => typeof value === "object").map((value) => value.key),
    [OPERATION_ID, OPERATION_ID],
  );
  assert.equal(values.size, 1);
});

test("disabled payment capability never creates a prepay attempt", async (t) => {
  const { page, calls, values } = paymentHarness(t, {
    async getPublicPolicies() {
      return { capabilities: { wechat_payment_available: false } };
    },
  });
  page.onLoad({ order_id: ORDER_ID });
  await flush();
  await flush();
  assert.equal(page.data.detail.order.canPay, false);
  await page.startPayment();
  assert.deepEqual(calls, []);
  assert.equal(values.size, 0);
});

test("a switched login cannot display an in-flight Order response from the previous principal", async (t) => {
  const binding = { principalId: PRINCIPAL_ID, generation: 1 };
  let resolveOrder;
  global.getApp = () => ({
    async ensureAuthenticated() {},
    getXiangwanAuthBinding() {
      return { ...binding };
    },
  });
  t.after(() => delete global.getApp);
  const page = createOrderDetailPageDefinition({
    getMyOrderDetail() {
      return new Promise((resolve) => {
        resolveOrder = resolve;
      });
    },
    async getPublicPolicies() {
      return { capabilities: { wechat_payment_available: true } };
    },
  });
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };
  page.onLoad({ order_id: ORDER_ID });
  await flush();
  binding.principalId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  binding.generation = 2;
  resolveOrder({
    order: {
      order_id: ORDER_ID,
      payment_status: "pending",
      can_continue_payment: true,
      payable_cents: 8800,
    },
  });
  await flush();
  assert.equal(page.data.detail, null);
  assert.match(page.data.errorMessage, /登录状态已变化/);
});

test("returning to an Order after an account switch clears the previous account's detail", async (t) => {
  const { page, binding } = paymentHarness(t);
  page.onLoad({ order_id: ORDER_ID });
  await flush();
  await flush();
  assert.equal(page.data.detail.order.orderId, ORDER_ID);
  binding.principalId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  binding.generation = 2;
  page.onShow();
  assert.equal(page.data.detail, null);
  assert.equal(page.data.paymentNeedsQuery, false);
});

test("rejected prepay refreshes a closed order and clears payment operation", async (t) => {
  let rejected = false;
  const message = "微信未能创建支付，本订单已关闭且未扣款。";
  const { page, values, calls } = paymentHarness(t, {
    async getMyOrderDetail() {
      return {
        order: {
          order_id: ORDER_ID,
          registration_id: REGISTRATION_ID,
          order_version: rejected ? 3 : 2,
          payable_cents: 8800,
          can_continue_payment: !rejected,
          payment_status: rejected ? "closed_unpaid" : "pending",
          payment_confirmation_pending: false,
          state: rejected ? "closed" : "pending_payment",
          outcome: rejected ? "closed_unpaid" : "pending_payment",
        },
        as_of: "2026-09-15T09:00:00Z",
      };
    },
    async createWeChatPrepayAttempt() {
      rejected = true;
      const error = new Error(message);
      error.statusCode = 409;
      throw error;
    },
  });
  page.onLoad({ order_id: ORDER_ID });
  await flush();
  await flush();
  await page.startPayment();
  assert.equal(page.data.detail.order.paymentStatus, "closed_unpaid");
  assert.equal(page.data.detail.order.canPay, false);
  assert.equal(page.data.paymentNeedsQuery, false);
  assert.equal(page.data.paymentMessage, message);
  assert.equal(values.size, 0);
  assert.deepEqual(calls, []);
});

test("registration flow auto-opens payment once and only redirects after server confirms participation", async (t) => {
  const { page, calls } = paymentHarness(t, {
    async getMyOrderDetail() {
      return {
        order: {
          order_id: ORDER_ID,
          registration_id: REGISTRATION_ID,
          order_version: 2,
          payable_cents: 8800,
          can_continue_payment: true,
          payment_status: "pending",
          state: "pending_payment",
          participation_status: "pending_payment",
        },
      };
    },
    async queryWeChatPayment() {
      calls.push("query");
      return { next_action: "retry_payment_query", retry_payment_allowed: false };
    },
  });
  const urls = [];
  global.wx.redirectTo = (v) => urls.push(v.url);
  page.onLoad({ order_id: ORDER_ID, registration_flow: "1" });
  await flush();
  await flush();
  if (page._paymentPromise) await page._paymentPromise;
  assert.equal(calls.filter((x) => x === "wx.payment").length, 1);
  assert.equal(urls.length, 0);
  page.onShow();
  await flush();
  await flush();
  assert.equal(calls.filter((x) => x === "wx.payment").length, 1);
  page.advanceRegistrationFlow({
    order: {
      registrationId: REGISTRATION_ID,
      paymentStatus: "paid_confirmed",
      participationStatus: "confirmed",
      hasActiveAccess: true,
    },
  });
  assert.match(urls[0], /registration-success/);
});

test("zero-settled registration routes to success without invoking WeChat", async (t) => {
  const { page, calls } = paymentHarness(t, {
    async getMyOrderDetail() {
      return {
        order: {
          order_id: ORDER_ID,
          registration_id: REGISTRATION_ID,
          payment_status: "settled_zero",
          participation_status: "confirmed",
          reservation_has_active_access: true,
          can_continue_payment: false,
          payable_cents: 0,
        },
      };
    },
  });
  const urls = [];
  global.wx.redirectTo = (v) => urls.push(v.url);
  page.onLoad({ order_id: ORDER_ID, registration_flow: "1" });
  await flush();
  await flush();
  assert.equal(calls.length, 0);
  assert.match(urls[0], /registration-success/);
});

test("free registration uses its owned result and never invents a payment order", async (t) => {
  const { page, calls } = paymentHarness(t, {
    async getMyRegistrationDetail(id) {
      assert.equal(id, REGISTRATION_ID);
      return {
        registration: {
          registration_id: id,
          instance_title: "免费活动",
          participation_status: "confirmed",
          has_active_access: true,
        },
      };
    },
  });
  const urls = [];
  global.wx.redirectTo = (v) => urls.push(v.url);
  page.onLoad({ registration_id: REGISTRATION_ID, registration_flow: "1" });
  await flush();
  await flush();
  assert.equal(calls.length, 0);
  assert.equal(page._orderId, undefined);
  assert.match(urls[0], /registration-success/);
});

test("failed payment stays on the same order and displays a modal even when result query is unavailable", async (t) => {
  const { page, calls } = paymentHarness(t, {
    async queryWeChatPayment() {
      calls.push("query");
      throw new Error("query offline");
    },
  });
  global.wx.requestPayment = ({ fail }) => fail({ errMsg: "payment fail" });
  page.onLoad({ order_id: ORDER_ID });
  await flush();
  await flush();
  await page.startPayment();
  assert.equal(page._orderId, ORDER_ID);
  assert.equal(page.data.paymentNeedsQuery, true);
  assert.equal(page.data.uiDialog.title, "支付失败");
  assert.equal(page.data.uiDialog.showCancel, false);
  assert.equal(calls.includes("query"), true);
});

test("a denied WeChat payment explains the permission issue and records only safe diagnostics", async (t) => {
  const { page, calls } = paymentHarness(t, {
    async queryWeChatPayment() {
      calls.push("query");
      return { next_action: "retry_payment_query", retry_payment_allowed: true };
    },
  });
  const diagnostics = [];
  global.wx.getRealtimeLogManager = () => ({ warn: (...args) => diagnostics.push(args) });
  global.wx.requestPayment = ({ fail }) =>
    fail({
      errno: 102,
      errCode: "60001",
      errMsg: "requestPayment:fail jsapi has no permission; raw provider detail",
    });
  page.onLoad({ order_id: ORDER_ID });
  await flush();
  await page.startPayment();

  assert.equal(calls.includes("query"), true);
  assert.match(page.data.uiDialog.content, /微信限制了当前小程序使用支付/);
  assert.doesNotMatch(page.data.uiDialog.content, /raw provider detail/);
  assert.deepEqual(diagnostics, [
    [
      "xiangwan.payment.invocation_failed",
      {
        orderSuffix: ORDER_ID.slice(-8),
        reason: "permission",
        errno: 102,
        errCode: 60001,
      },
    ],
  ]);
});

for (const action of ["verifyPayment", "startPayment"]) {
  test(`${action} settled while hidden restores usable controls on return`, async (t) => {
    let resolveQuery;
    const query = new Promise((resolve) => {
      resolveQuery = resolve;
    });
    const { page } = paymentHarness(t, { queryWeChatPayment: () => query });
    page.onLoad({ order_id: ORDER_ID });
    page.onShow();
    await flush();
    const operation = page[action]();
    await flush();
    assert.equal(page.data.paymentBusy, true);
    page.onHide();
    resolveQuery({ next_action: "retry_payment_query", retry_payment_allowed: true });
    await operation;
    page.onShow();
    await flush();
    assert.equal(page.data.loading, false);
    assert.equal(
      page.data.paymentBusy,
      false,
      "a completed operation must not leave returning users locked out",
    );
  });
}

test("a query completed after unload starts no detail read or page update", async (t) => {
  let resolveQuery;
  const query = new Promise((resolve) => {
    resolveQuery = resolve;
  });
  const { page } = paymentHarness(t, { queryWeChatPayment: () => query });
  let detailReads = 0;
  const loadDetail = page.loadDetail.bind(page);
  page.loadDetail = () => {
    detailReads++;
    return loadDetail();
  };
  page.onLoad({ order_id: ORDER_ID });
  page.onShow();
  await flush();
  const operation = page.verifyPayment();
  await flush();
  page.onUnload();
  const readsAtLeave = detailReads;
  const updates = [];
  page.setData = (changes) => {
    updates.push(changes);
  };
  resolveQuery({ next_action: "retry_payment_query", retry_payment_allowed: true });
  await operation;
  assert.equal(
    detailReads,
    readsAtLeave,
    "settling the original query must not fetch a destroyed page again",
  );
  assert.deepEqual(updates, []);
});

test("returning while the query is still pending keeps payment locked until completion", async (t) => {
  let resolveQuery;
  let queries = 0;
  const query = new Promise((resolve) => {
    resolveQuery = resolve;
  });
  const { page } = paymentHarness(t, {
    queryWeChatPayment: () => {
      queries++;
      return query;
    },
  });
  page.onLoad({ order_id: ORDER_ID });
  page.onShow();
  await flush();
  const operation = page.verifyPayment();
  await flush();
  page.onHide();
  page.onShow();
  await flush();
  assert.equal(page.data.paymentBusy, true);
  assert.equal(page.verifyPayment(), operation);
  assert.equal(queries, 1);
  resolveQuery({ next_action: "retry_payment_query", retry_payment_allowed: true });
  await operation;
  assert.equal(page.data.paymentBusy, false);
});

for (const status of ["paid_confirmed", "settled_zero", "closed_unpaid"]) {
  test(`a late unknown query cannot override the newer ${status} order`, async (t) => {
    let queried = false;
    const { page } = paymentHarness(t, {
      async queryWeChatPayment() {
        queried = true;
        return { next_action: "wait_for_payment_confirmation", retry_payment_allowed: false };
      },
      async getMyOrderDetail() {
        return {
          order: {
            order_id: ORDER_ID,
            registration_id: REGISTRATION_ID,
            order_version: queried ? 3 : 2,
            payable_cents: status === "settled_zero" ? 0 : 8800,
            payment_status: queried ? status : "unknown",
            can_continue_payment: false,
            payment_confirmation_pending: !queried,
            state: queried ? (status === "closed_unpaid" ? "closed" : "paid") : "pending_payment",
            outcome: queried ? status : "payment_confirming",
          },
        };
      },
    });
    page.onLoad({ order_id: ORDER_ID });
    page.onShow();
    await flush();
    await page.verifyPayment();
    assert.equal(page.data.detail.order.paymentStatus, status);
    assert.equal(page.data.paymentNeedsQuery, false);
    assert.match(
      page.data.paymentMessage,
      status === "closed_unpaid"
        ? /订单已关闭/
        : status === "settled_zero"
          ? /零元结算已确认/
          : /服务端确认/,
    );
    assert.doesNotMatch(page.data.paymentMessage, /仍在确认|请勿重复付款/);
  });
}

function paymentOrderSnapshot(paymentStatus, version) {
  const waiting = paymentStatus === "unknown" || paymentStatus === "pending";
  return {
    order: {
      order_id: ORDER_ID,
      registration_id: REGISTRATION_ID,
      order_version: version,
      payable_cents: paymentStatus === "settled_zero" ? 0 : 8800,
      can_continue_payment: paymentStatus === "pending",
      payment_status: paymentStatus,
      payment_confirmation_pending: paymentStatus === "unknown",
      state: paymentStatus === "closed_unpaid" ? "closed" : waiting ? "pending_payment" : "paid",
      outcome:
        paymentStatus === "unknown"
          ? "payment_confirming"
          : paymentStatus === "pending"
            ? "pending_payment"
            : paymentStatus,
    },
  };
}

for (const status of ["paid_confirmed", "settled_zero"]) {
  test(`${status} result navigation can be retried after a single redirect failure`, async (t) => {
    const redirects = [];
    const { page, calls } = paymentHarness(t, {
      async getMyOrderDetail() {
        const snapshot = paymentOrderSnapshot(status, 3);
        snapshot.order.participation_status = "confirmed";
        snapshot.order.reservation_has_active_access = true;
        return snapshot;
      },
    });
    global.wx.redirectTo = (navigation) => redirects.push(navigation);
    page.onLoad({ order_id: ORDER_ID, registration_flow: "1" });
    page.onShow();
    await flush();
    assert.equal(redirects.length, 1);
    await page.onPullDownRefresh();
    assert.equal(redirects.length, 1, "a pending redirect cannot be duplicated");
    redirects[0].fail();
    assert.match(page.data.resultNavigationMessage, /报名已确认/);
    assert.equal(page.data.detail.order.paymentStatus, status);
    page.retry();
    await flush();
    assert.equal(redirects.length, 2);
    assert.equal(
      redirects[1].url,
      `/pages/registration-success/index?registration_id=${REGISTRATION_ID}`,
    );
    redirects[1].success();
    assert.equal(page.data.resultNavigationMessage, "");
    await page.onPullDownRefresh();
    assert.equal(redirects.length, 2, "a successful redirect cannot be issued again");
    assert.deepEqual(calls, []);
  });
}

for (const attachedOrder of [false, true]) {
  test(`a registration link recovers its ${attachedOrder ? "associated order" : "free success"} redirect`, async (t) => {
    const reads = [];
    const redirects = [];
    const { page, calls } = paymentHarness(t, {
      async getMyRegistrationDetail(registrationId) {
        reads.push(registrationId);
        return {
          registration: {
            registration_id: REGISTRATION_ID,
            has_active_access: true,
            participation_status: "confirmed",
            order: attachedOrder ? { order_id: ORDER_ID, payment_status: "settled_zero" } : null,
          },
        };
      },
    });
    global.wx.redirectTo = (navigation) => redirects.push(navigation);
    page.onLoad({ registration_id: REGISTRATION_ID, registration_flow: "1" });
    page.onShow();
    await flush();
    assert.equal(redirects.length, 1);
    redirects[0].fail();
    assert.match(page.data.resultNavigationMessage, attachedOrder ? /关联订单/ : /报名已确认/);
    page.retry();
    await flush();
    assert.equal(redirects.length, 2);
    assert.equal(
      redirects[1].url,
      attachedOrder
        ? `/pages/order-detail/index?order_id=${ORDER_ID}&registration_flow=1`
        : `/pages/registration-success/index?registration_id=${REGISTRATION_ID}`,
    );
    redirects[1].success();
    assert.deepEqual(reads, [REGISTRATION_ID, REGISTRATION_ID]);
    assert.deepEqual(calls, []);
  });
}

for (const status of ["paid_confirmed", "settled_zero", "closed_unpaid"]) {
  test(`a query reread superseded by refresh cannot reopen ${status}`, async (t) => {
    let reads = 0;
    let resolveOldRead;
    let notifyOldRead;
    const oldReadStarted = new Promise((resolve) => {
      notifyOldRead = resolve;
    });
    const oldRead = new Promise((resolve) => {
      resolveOldRead = resolve;
    });
    const { page, calls } = paymentHarness(t, {
      async queryWeChatPayment() {
        return { next_action: "wait_for_payment_confirmation", retry_payment_allowed: false };
      },
      async getMyOrderDetail() {
        reads += 1;
        if (reads === 2) {
          notifyOldRead();
          return oldRead;
        }
        return reads === 1 ? paymentOrderSnapshot("unknown", 2) : paymentOrderSnapshot(status, 3);
      },
    });
    page.onLoad({ order_id: ORDER_ID });
    page.onShow();
    await flush();
    const query = page.verifyPayment();
    await oldReadStarted;
    await page.onPullDownRefresh();
    assert.equal(page.data.detail.order.paymentStatus, status);
    assert.equal(page.data.paymentNeedsQuery, false);
    resolveOldRead(paymentOrderSnapshot("unknown", 2));
    await query;
    assert.equal(page.data.detail.order.paymentStatus, status);
    assert.equal(page.data.paymentNeedsQuery, false);
    assert.doesNotMatch(page.data.paymentMessage, /仍在确认|请勿重复付款/);
    assert.equal(page._freshRetryPermit, null);
    assert.deepEqual(calls, []);
  });
}

test("an unsuccessful query leaves a terminal order rendered by pull-down refresh alone", async (t) => {
  let rejectQuery;
  const slowQuery = new Promise((_, reject) => {
    rejectQuery = reject;
  });
  let status = "unknown";
  const { page } = paymentHarness(t, {
    queryWeChatPayment: () => slowQuery,
    getMyOrderDetail: async () => paymentOrderSnapshot(status, status === "unknown" ? 2 : 3),
  });
  page.onLoad({ order_id: ORDER_ID });
  page.onShow();
  await flush();
  const query = page.verifyPayment();
  await flush();
  status = "paid_confirmed";
  await page.onPullDownRefresh();
  rejectQuery(new Error("旧查单失败"));
  await query;
  assert.equal(page.data.detail.order.paymentStatus, "paid_confirmed");
  assert.equal(page.data.paymentNeedsQuery, false);
  assert.equal(page.data.paymentMessage, "");
});

test("a prepay response cannot open the cashier after the displayed order closes", async (t) => {
  let resolvePrepay;
  let notifyRequested;
  const requested = new Promise((resolve) => {
    notifyRequested = resolve;
  });
  const prepay = new Promise((resolve) => {
    resolvePrepay = resolve;
  });
  let closed = false;
  const { page, calls, values } = paymentHarness(t, {
    getMyOrderDetail: async () =>
      closed ? paymentOrderSnapshot("closed_unpaid", 3) : paymentOrderSnapshot("pending", 2),
    createWeChatPrepayAttempt() {
      notifyRequested();
      return prepay;
    },
  });
  page.onLoad({ order_id: ORDER_ID });
  page.onShow();
  await flush();
  const payment = page.startPayment();
  await requested;
  closed = true;
  await page.onPullDownRefresh();
  resolvePrepay({
    attempt_status: "ready",
    next_action: "invoke_wechat_payment",
    payment_parameters: {},
  });
  await payment;
  assert.equal(page.data.detail.order.paymentStatus, "closed_unpaid");
  assert.equal(page.data.paymentNeedsQuery, false);
  assert.deepEqual(calls, []);
  assert.equal(values.size, 0);
});

for (const callback of ["cancel", "failure"]) {
  test(`a ${callback} SDK callback shows no false failure after server-confirmed payment`, async (t) => {
    const { page } = paymentHarness(t);
    global.wx.requestPayment = ({ fail }) => fail({ errMsg: `requestPayment:fail ${callback}` });
    page.onLoad({ order_id: ORDER_ID });
    page.onShow();
    await flush();
    await page.startPayment();
    assert.equal(page.data.detail.order.paymentStatus, "paid_confirmed");
    assert.equal(page.data.paymentNeedsQuery, false);
    assert.equal(page.data.uiDialog, null);
  });
}

test("server-confirmed query suppresses a false SDK failure even if the detail reload fails", async (t) => {
  let confirmed = false;
  const { page } = paymentHarness(t, {
    async queryWeChatPayment() {
      confirmed = true;
      return { next_action: "payment_confirmed", retry_payment_allowed: false };
    },
    async getMyOrderDetail() {
      if (confirmed) throw new Error("detail offline");
      return {
        order: {
          order_id: ORDER_ID,
          registration_id: REGISTRATION_ID,
          order_version: 2,
          payable_cents: 8800,
          can_continue_payment: true,
          payment_status: "pending",
          payment_confirmation_pending: false,
          state: "pending_payment",
          outcome: "pending_payment",
        },
      };
    },
  });
  page.onLoad({ order_id: ORDER_ID });
  page.onShow();
  await flush();
  await page.startPayment();
  assert.match(page.data.paymentMessage, /服务端确认/);
  assert.ok(page.data.errorMessage);
  assert.equal(page.data.uiDialog, null);
});

test("recovering an existing payment operation respects a server-confirmed Order", async (t) => {
  const { page, calls, values, binding } = paymentHarness(t);
  values.set(`xiangwan:wechat-prepay:${ORDER_ID}`, {
    principal_id: binding.principalId,
    order_id: ORDER_ID,
    order_version: 2,
    payable_cents: 8800,
    operation_key: OPERATION_ID,
  });
  page.onLoad({ order_id: ORDER_ID });
  page.onShow();
  await flush();
  await page.startPayment();
  assert.deepEqual(calls, ["query"]);
  assert.equal(page.data.detail.order.paymentStatus, "paid_confirmed");
  assert.equal(page.data.paymentNeedsQuery, false);
  assert.match(page.data.paymentMessage, /服务端确认/);
  assert.equal(values.size, 0);
});

for (const status of ["paid_confirmed", "settled_zero", "closed_unpaid"]) {
  test(`recovering an old operation cannot reopen a newer ${status} Order`, async (t) => {
    let queried = false;
    const { page, values, binding, calls } = paymentHarness(t, {
      async queryWeChatPayment() {
        queried = true;
        return { next_action: "wait_for_payment_confirmation", retry_payment_allowed: false };
      },
      async getMyOrderDetail() {
        return {
          order: {
            order_id: ORDER_ID,
            registration_id: REGISTRATION_ID,
            order_version: queried ? 3 : 2,
            payable_cents: queried && status === "settled_zero" ? 0 : 8800,
            payment_status: queried ? status : "pending",
            can_continue_payment: !queried,
            payment_confirmation_pending: false,
            state: queried ? (status === "closed_unpaid" ? "closed" : "paid") : "pending_payment",
            outcome: queried ? status : "pending_payment",
          },
        };
      },
    });
    values.set(`xiangwan:wechat-prepay:${ORDER_ID}`, {
      principal_id: binding.principalId,
      order_id: ORDER_ID,
      order_version: 2,
      payable_cents: 8800,
      operation_key: OPERATION_ID,
    });
    page.onLoad({ order_id: ORDER_ID });
    page.onShow();
    await flush();
    await page.startPayment();
    assert.deepEqual(calls, []);
    assert.equal(page.data.detail.order.paymentStatus, status);
    assert.equal(page.data.paymentNeedsQuery, false);
    assert.doesNotMatch(page.data.paymentMessage, /仍在确认/);
    assert.equal(values.size, 0);
  });
}

test("refund query keeps the cancellation and refund result after a paid detail reload", async (t) => {
  const { page } = paymentHarness(t, {
    async getMyOrderDetail() {
      return {
        order: {
          order_id: ORDER_ID,
          registration_id: REGISTRATION_ID,
          order_version: 3,
          payable_cents: 8800,
          payment_status: "paid_confirmed",
          participation_status: "cancelled",
          state: "refund_processing",
          outcome: "refund_processing",
        },
      };
    },
    async queryWeChatPayment() {
      return { next_action: "refund_processing", retry_payment_allowed: false };
    },
  });
  page.onLoad({ order_id: ORDER_ID });
  await flush();
  await page.verifyPayment();
  assert.match(page.data.paymentMessage, /报名资格未保留，退款正在处理/);
  assert.equal(page.data.paymentNeedsQuery, false);
});

test("a ready prepay with withheld parameters queries first and awaits an explicit retry", async (t) => {
  let prepay = 0;
  let cashier = 0;
  let query = 0;
  const { page } = paymentHarness(t, {
    async createWeChatPrepayAttempt() {
      prepay += 1;
      if (prepay === 1)
        return { attempt_status: "unknown", next_action: "payment_confirmation_pending" };
      return {
        attempt_status: "ready",
        next_action: "invoke_wechat_payment",
        payment_parameters: {
          timeStamp: "1789290000",
          nonceStr: "nonce",
          package: "prepay_id=abc",
          signType: "RSA",
          paySign: "signed",
        },
      };
    },
    async queryWeChatPayment() {
      query += 1;
      return { next_action: "retry_payment_query", retry_payment_allowed: true };
    },
  });
  global.wx.requestPayment = ({ fail }) => {
    cashier += 1;
    fail({ errMsg: "requestPayment:fail cancel" });
  };
  page.onLoad({ order_id: ORDER_ID });
  await flush();
  await page.startPayment();
  assert.equal(prepay, 1);
  assert.equal(query, 1);
  assert.equal(cashier, 0);
  assert.match(page.data.paymentMessage, /当前未付款/);
  await page.startPayment();
  assert.equal(prepay, 2);
  assert.equal(query, 2);
  assert.equal(cashier, 1);
});

test("only receiving complete keeps cashier diagnostics separate from the verified status", async (t) => {
  const events = [];
  const { page } = paymentHarness(t, {
    async queryWeChatPayment() {
      return { next_action: "retry_payment_query" };
    },
  });
  global.wx.requestPayment = ({ complete }) => complete({ errMsg: "sdk-runtime-detail" });
  global.wx.getRealtimeLogManager = () => ({
    warn(...args) {
      events.push(args);
    },
  });
  page.onLoad({ order_id: ORDER_ID });
  await flush();
  await page.startPayment();
  assert.equal(page.data.uiDialog.title, "支付结果待确认");
  assert.match(page.data.uiDialog.content, /77777777/);
  assert.equal(events[0][1].reason, "callback_missing");
  assert.doesNotMatch(JSON.stringify(events), /sdk-runtime-detail/);
});
