"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createMyRegistrationsPageDefinition } = require("./index");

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

test("my registrations waits for session hydration without triggering login", async (t) => {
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
  t.after(() => {
    delete global.getApp;
  });
  const page = createMyRegistrationsPageDefinition({
    async getMyRegistrations() {
      calls += 1;
      return { active_state: "all", items: [], next_cursor: "" };
    },
  });
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };
  page.onLoad();
  page.onShow();
  assert.equal(calls, 0);

  resolveRuntime(true);
  await flush();
  await flush();

  assert.equal(calls, 1);
  assert.equal(page.data.needsLogin, false);
});

test("my registrations presents an explicit login action for anonymous users", async (t) => {
  let calls = 0;
  global.getApp = () => ({
    runtimeReady: Promise.resolve(true),
    weconqAuth: { hasValidSession: () => false },
  });
  t.after(() => {
    delete global.getApp;
  });
  const page = createMyRegistrationsPageDefinition({
    async getMyRegistrations() {
      calls += 1;
      return {};
    },
  });
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };
  page.onLoad();
  page.onShow();
  await flush();

  assert.equal(calls, 0);
  assert.equal(page.data.needsLogin, true);
  assert.equal(page.data.loading, false);
});

test("unified bookings retain free, coupon-zero and paid registrations with distinct money facts", async () => {
  const page = createMyRegistrationsPageDefinition({
    async getMyRegistrations() {
      return {
        active_state: "all",
        items: [
          { registration_id: "free", session_id: "s1", state: "registered" },
          {
            registration_id: "coupon",
            session_id: "s2",
            state: "registered",
            order: { order_id: "o2", payable_cents: 0, payment_status: "settled_zero" },
          },
          {
            registration_id: "paid",
            session_id: "s3",
            state: "refund_processing",
            order: { order_id: "o3", payable_cents: 5000, payment_status: "paid_confirmed" },
            refund: {
              refund_status: "processing",
              requested_refund_cents: 5000,
              successful_refund_cents: 0,
            },
          },
        ],
      };
    },
  });
  page.setData = (changes) => Object.assign(page.data, changes);
  page.onLoad();
  await page.loadRegistrations(false);
  assert.equal(page.data.items.length, 3);
  assert.equal(page.data.items[0].orderId, "");
  assert.equal(page.data.items[0].paymentText, "免费");
  assert.equal(page.data.items[1].paymentStatus, "settled_zero");
  assert.equal(page.data.items[2].paymentStatus, "paid_confirmed");
  assert.equal(page.data.items[2].refund.successfulRefundCents, 0);
});

test("filter changes discard old cards and cursors even when the new query fails", async () => {
  const calls = [];
  const page = createMyRegistrationsPageDefinition({
    async getMyRegistrations(filter) {
      calls.push(filter);
      throw new Error("offline");
    },
  });
  page.setData = (changes) => Object.assign(page.data, changes);
  page.onLoad();
  page.data.items = [{ registrationId: "old" }];
  page.data.nextCursor = "old-page";
  page.selectState({ detail: { value: "refund_processing" } });
  await flush();
  assert.deepEqual(page.data.items, []);
  assert.equal(page.data.nextCursor, "");
  assert.equal(calls[0].state, "refund_processing");
  assert.equal(calls[0].cursor, "");
  page.selectState({ detail: { value: "unsafe" } });
  assert.equal(calls.length, 1);
});

test("payment detail links use the current owner's exact registration order; free rows do not invent orders", (t) => {
  const calls = [];
  global.wx = { navigateTo: (options) => calls.push(options.url) };
  t.after(() => delete global.wx);
  const page = createMyRegistrationsPageDefinition();
  page._listOwner = { principalId: "11111111-1111-4111-8111-111111111111", generation: 0 };
  page.data.items = [
    { registrationId: "free", orderId: "" },
    { registrationId: "paid", orderId: "order/id" },
  ];
  const open = (id) => page.openOrder({ currentTarget: { dataset: { registrationId: id } } });
  open("free");
  open("unknown");
  open("paid");
  global.getApp = () => ({
    globalData: { principalId: "22222222-2222-4222-8222-222222222222" },
    weconqAuth: { hasValidSession: () => true },
  });
  open("paid");
  assert.deepEqual(calls, ["/pages/order-detail/index?order_id=order%2Fid"]);
});

test("reservation links require a currently loaded record from the same owner", (t) => {
  const calls = [];
  global.wx = { navigateTo: (options) => calls.push(options.url) };
  t.after(() => delete global.wx);
  const page = createMyRegistrationsPageDefinition();
  page._listOwner = { principalId: "11111111-1111-4111-8111-111111111111", generation: 0 };
  page.data.items = [{ registrationId: "my/registration" }];
  const open = (id) =>
    page.openRegistration({ currentTarget: { dataset: { registrationId: id } } });
  open("unknown");
  open("my/registration");
  global.getApp = () => ({
    globalData: { principalId: "22222222-2222-4222-8222-222222222222" },
    weconqAuth: { hasValidSession: () => true },
  });
  open("my/registration");
  assert.deepEqual(calls, ["/pages/registration-detail/index?registration_id=my%2Fregistration"]);
});
