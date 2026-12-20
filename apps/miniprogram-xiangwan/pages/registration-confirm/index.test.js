"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const {
  createRegistrationConfirmPageDefinition,
  optionalSessionId,
  registrationConflictReason,
} = require("./index");
const { buildRegistrationDraft } = require("../../features/registration/model");
const S = "11111111-1111-4111-8111-111111111111",
  R = "22222222-2222-4222-8222-222222222222",
  O = "77777777-7777-4777-8777-777777777777",
  P = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const flush = () => new Promise((r) => setImmediate(r));
function fixture(t, { price = 0, ...overrides } = {}) {
  const calls = [],
    navigations = [];
  let seq = 1,
    memory;
  const owner = { principalId: P, generation: 1 };
  const contact = {
    configured: true,
    nickname: "小林",
    phone_e164: "+8613812345678",
    privacy_policy_version: "privacy-v1",
    contact_policy_version: "contact-v1",
  };
  const detail = {
    session_id: S,
    instance_id: R,
    series_id: O,
    instance_title: "第13期天津AI圆桌派",
    session_title: "内部第一场",
    activity_type: "roundtable",
    publication_version: 1,
    price_cents: price,
    session_start_at: "2999-10-08T01:00:00Z",
    session_end_at: "2999-10-08T03:00:00Z",
    registration_start_at: "2026-01-01T00:00:00Z",
    registration_end_at: "2999-10-07T23:59:00Z",
    delivery: { mode: "offline", venue_name: "和平区·咖啡馆", address: "测试地址" },
    display: { state: "open", registration_allowed: true, sellable_capacity: 10 },
    cta: { action: "start_registration", label: "register_now", enabled: true },
  };
  const policies = {
    published_versions: [
      { kind: "privacy", version: "privacy-v1" },
      { kind: "manual_contact", version: "contact-v1" },
    ],
    capabilities: {
      privacy_notice_available: true,
      manual_registration_contact_available: true,
      wechat_payment_available: true,
    },
    manual_registration_contact_policy: { version: "contact-v1", content: "活动通知" },
  };
  const app = {
    globalData: { apiBaseUrl: "https://api.xiangwanai.cn" },
    ensureAuthenticated: async () => {},
    getXiangwanAuthBinding: () => ({ ...owner }),
    getRegistrationDraft: () => (memory ? structuredClone(memory) : null),
    setRegistrationDraft: (v) => {
      memory = structuredClone(v);
    },
    clearRegistrationDraft: () => {
      memory = null;
    },
    setRegistrationReceipt: (v) => {
      app.receipt = v;
    },
    markRegistrationConflict: () => calls.push("conflict"),
    getXiangwanProfile: () => ({}),
  };
  const api = {
    newIdempotencyKey: () => `33333333-3333-4333-8333-${String(seq++).padStart(12, "0")}`,
    getSessionDetail: async () => structuredClone(detail),
    getPublicPolicies: async () => policies,
    getRegistrationContact: async () => ({ ...contact }),
    getSessionQuestionnaire: async () => null,
    getMyCoupons: async () => ({ items: [] }),
    previewRegistration: async (_id, payload) => {
      calls.push("preview");
      return {
        session_id: S,
        instance_publication_version: payload.instance_publication_version,
        questionnaire_version_id: payload.questionnaire_version_id,
        coupon_id: payload.coupon_id || null,
        original_price_cents: price,
        discount_cents: payload.coupon_id ? price : 0,
        payable_cents: payload.coupon_id ? 0 : price,
        currency: "CNY",
        quoted_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 60000).toISOString(),
      };
    },
    createRegistration: async (...args) => {
      calls.push(args);
      return {
        session_id: S,
        registration_id: R,
        participation_status: "confirmed",
        ...(price ? { order: { order_id: O, payable_cents: price } } : {}),
      };
    },
    ...overrides,
  };
  memory = buildRegistrationDraft({
    detail,
    policies,
    contactName: contact.nickname,
    contactPhone: contact.phone_e164,
    contactAcknowledged: true,
    questionnaire: null,
    answers: {},
    idempotencyKey: api.newIdempotencyKey(),
  }).value;
  global.getApp = () => app;
  global.wx = {
    openPrivacyContract() {},
    navigateTo: (v) => navigations.push(v.url),
    redirectTo: (v) => navigations.push(v.url),
    reLaunch: (v) => navigations.push(v.url),
  };
  t.after(() => {
    delete global.getApp;
    delete global.wx;
    delete global.getCurrentPages;
  });
  const page = createRegistrationConfirmPageDefinition(api);
  page.data = { ...page.data };
  page.setData = (v) => {
    page.data = { ...page.data, ...v };
  };
  page.onLoad({ session_id: S });
  page.onShow();
  return {
    page,
    api,
    app,
    detail,
    contact,
    owner,
    calls,
    navigations,
    get memory() {
      return memory;
    },
  };
}
test("confirmation shows a server quote and refuses unchecked activity notice", async (t) => {
  const f = fixture(t, { price: 990 });
  await flush();
  assert.equal(f.page.data.quote.payableText, "¥9.90");
  assert.equal(f.page.data.draft.contactPhoneMasked.includes("****"), true);
  f.page.submitRegistration();
  assert.match(f.page.data.submitMessage, /活动须知/);
  assert.equal(f.calls.some(Array.isArray), false);
});
for (const price of [0, 990])
  test(`confirmed registration routes through exact result page, price=${price}`, async (t) => {
    const f = fixture(t, { price });
    await flush();
    f.page.updateNotice({ detail: { value: ["notice"] } });
    await f.page.submitRegistration();
    assert.equal(f.app.receipt.registration_id, R);
    assert.equal(f.memory, null);
    assert.equal(
      f.navigations[0],
      price
        ? `/pages/order-detail/index?order_id=${O}&registration_flow=1`
        : `/pages/order-detail/index?registration_id=${R}&registration_flow=1`,
    );
  });
test("double click sends one write and every submit rechecks the server quote", async (t) => {
  let release;
  const f = fixture(t, {
    createRegistration: () =>
      new Promise((r) => {
        release = r;
      }),
  });
  await flush();
  f.page.data.noticeAcknowledged = true;
  const a = f.page.submitRegistration(),
    b = f.page.submitRegistration();
  assert.equal(a, b);
  await flush();
  release({ registration_id: R, session_id: S });
  await a;
  assert.equal(f.calls.filter((v) => v === "preview").length, 2);
});
test("unknown write freezes contact, coupon and operation across page reload; replay bypasses stale preview", async (t) => {
  let n = 0;
  const writes = [];
  const f = fixture(t, {
    createRegistration: async (...args) => {
      writes.push(structuredClone(args));
      if (n++ === 0) throw new Error("request:fail timeout");
      return { registration_id: R, session_id: S };
    },
  });
  await flush();
  f.page.data.noticeAcknowledged = true;
  await f.page.submitRegistration();
  assert.equal(f.page.data.writeUnknown, true);
  const count = f.calls.length;
  f.page.editContact();
  assert.equal(f.navigations.length, 0);
  f.detail.price_cents = 100;
  const second = createRegistrationConfirmPageDefinition(f.api);
  second.data = { ...second.data };
  second.setData = (v) => {
    second.data = { ...second.data, ...v };
  };
  second.onLoad({ session_id: S });
  await flush();
  await second.submitRegistration();
  assert.deepEqual(writes[1], writes[0]);
  assert.equal(f.calls.length, count);
});
test("changed price or questionnaire cannot silently replace the displayed snapshot", async (t) => {
  const f = fixture(t);
  await flush();
  f.detail.price_cents = 10;
  await f.page.refreshPreparation();
  assert.equal(f.page.data.conflicted, true);
  f.page.data.noticeAcknowledged = true;
  f.page.submitRegistration();
  assert.equal(f.calls.some(Array.isArray), false);
});
test("quote read failure blocks creating an order", async (t) => {
  const f = fixture(t, {
    previewRegistration: async () => {
      throw new Error("network");
    },
  });
  await flush();
  assert.ok(f.page.data.quoteError);
  f.page.data.noticeAcknowledged = true;
  f.page.submitRegistration();
  assert.equal(f.calls.some(Array.isArray), false);
});
test("changed quote during submit requires another review without writing", async (t) => {
  const f = fixture(t, { price: 990 });
  await flush();
  f.api.previewRegistration = async () => ({
    ...f.page._draft.confirmedQuote,
    discount_cents: 990,
    payable_cents: 0,
  });
  f.page.data.noticeAcknowledged = true;
  await f.page.submitRegistration();
  assert.equal(f.calls.some(Array.isArray), false);
  assert.match(f.page.data.submitMessage, /费用已变化/);
});
test("nickname edits return to confirmation and refresh masked contact with a new operation", async (t) => {
  const f = fixture(t);
  await flush();
  const key = f.page._draft.idempotencyKey;
  f.page.editContact();
  assert.match(f.navigations[0], /edit_contact=1&return_confirmation=1/);
  f.contact.nickname = "新的昵称";
  await f.page.refreshPreparation();
  assert.equal(f.page.data.draft.contactName, "新的昵称");
  assert.notEqual(f.page._draft.idempotencyKey, key);
});
test("coupon selection changes the operation and reads the discount from the server", async (t) => {
  const f = fixture(t, { price: 990 });
  await flush();
  const key = f.page._draft.idempotencyKey;
  f.page.data.coupons = [{ couponId: R }];
  f.page.selectCoupon({ detail: { value: R } });
  await flush();
  assert.notEqual(f.page._draft.idempotencyKey, key);
  assert.equal(f.page.data.quote.payable_cents, 0);
  assert.equal(f.page._draft.payload.coupon_id, R);
  const selectedKey = f.page._draft.idempotencyKey;
  f.page.selectCoupon({ detail: { value: "" } });
  await flush();
  assert.equal(f.page._draft.payload.coupon_id, undefined);
  assert.equal(f.page.data.quote.payable_cents, 990);
  assert.notEqual(f.page._draft.idempotencyKey, selectedKey);
});
test("auth switch clears old private confirmation presentation", async (t) => {
  const f = fixture(t);
  await flush();
  f.owner.principalId = R;
  await f.page.refreshPreparation();
  assert.equal(f.page.data.draft, null);
  assert.match(f.page.data.invalidMessage, /登录状态/);
});
test("a completed background write is retained and resumes its exact result page", async (t) => {
  let release;
  const f = fixture(t, {
    createRegistration: () =>
      new Promise((r) => {
        release = r;
      }),
  });
  await flush();
  f.page.data.noticeAcknowledged = true;
  const pending = f.page.submitRegistration();
  await flush();
  f.page.onHide();
  release({ registration_id: R, session_id: S });
  await pending;
  assert.equal(f.memory, null);
  assert.equal(f.navigations.length, 0);
  f.page.onShow();
  assert.match(f.navigations[0], /registration_id=/);
});
test("return to detail finds the real stack distance and creates no registration", async (t) => {
  const f = fixture(t);
  await flush();
  let delta;
  global.getCurrentPages = () => [
    { route: "pages/session-detail/index", _sessionId: S },
    { route: "pages/registration-confirm/index" },
  ];
  global.wx.navigateBack = (v) => {
    delta = v.delta;
  };
  f.page.backToDetail();
  assert.equal(delta, 1);
  assert.equal(f.calls.some(Array.isArray), false);
});
test("invalid route is rejected before private reads", (t) => {
  global.getApp = () => ({ getRegistrationDraft: () => null });
  t.after(() => delete global.getApp);
  const p = createRegistrationConfirmPageDefinition({});
  p.setData = (v) => {
    p.data = { ...p.data, ...v };
  };
  p.onLoad({ session_id: "bad" });
  assert.ok(p.data.invalidMessage);
  assert.equal(optionalSessionId("bad"), "");
  assert.equal(registrationConflictReason({ statusCode: 409 }), "unknown_conflict");
});

test("a definitive conflict after unknown replay unlocks the refresh action", async (t) => {
  let count = 0;
  const f = fixture(t, {
    createRegistration: async () => {
      if (count++ === 0) throw new Error("request:fail timeout");
      throw { statusCode: 409, body: { data: { reason: "registration_facts_changed" } } };
    },
  });
  await flush();
  f.page.data.noticeAcknowledged = true;
  await f.page.submitRegistration();
  assert.equal(f.page.data.writeUnknown, true);
  await f.page.submitRegistration();
  assert.equal(f.page.data.writeUnknown, false);
  assert.equal(f.page.data.conflictAction, "refresh_form");
  f.page.backToForm();
  assert.match(f.navigations[0], /pages\/registration\/index/);
});

test("notice changed before submission requires fresh agreement and sends no write", async (t) => {
  const f = fixture(t);
  await flush();
  f.page.updateNotice({ detail: { value: ["notice"] } });
  f.detail.content_blocks = [
    { type: "title", title: "活动须知" },
    { type: "text", body: "请携带电脑\n提前到场" },
  ];
  await f.page.submitRegistration();
  assert.equal(f.page.data.noticeAcknowledged, false);
  assert.equal(f.page.data.noticeExpanded, true);
  assert.match(f.page.data.draft.activityNotice, /携带电脑/);
  assert.equal(f.calls.some(Array.isArray), false);
  assert.match(f.page.data.submitMessage, /须知已更新/);
  f.page.updateNotice({ detail: { value: ["notice"] } });
  await f.page.submitRegistration();
  assert.equal(f.calls.filter(Array.isArray).length, 1);
});

test("returning to confirmation resets agreement only when the published notice changed", async (t) => {
  const f = fixture(t);
  await flush();
  f.page.data.noticeAcknowledged = true;
  await f.page.refreshPreparation();
  assert.equal(f.page.data.noticeAcknowledged, true);
  f.detail.content_blocks = [{ type: "text", title: "活动须知", body: "新须知" }];
  await f.page.refreshPreparation();
  assert.equal(f.page.data.noticeAcknowledged, false);
  assert.equal(f.page.data.draft.activityNotice, "新须知");
});

test("notice lookup failure does not register or discard the confirmation draft", async (t) => {
  const f = fixture(t);
  await flush();
  f.page.data.noticeAcknowledged = true;
  f.api.getSessionDetail = async () => {
    throw new Error("network failure");
  };
  await f.page.submitRegistration();
  assert.equal(f.calls.some(Array.isArray), false);
  assert.ok(f.memory);
  assert.equal(f.memory.submissionStarted, false);
});

test("zero-price confirmation presents numeric monetary facts and a compressed same-day schedule", async (t) => {
  const f = fixture(t);
  await flush();
  assert.equal(f.page.data.quote.priceText, "¥0.00");
  assert.equal(f.page.data.quote.discountText, "¥0.00");
  assert.equal(f.page.data.quote.payableText, "¥0.00");
  assert.ok(f.page.data.draft.scheduleText.includes("年"));
});

test("coupon selection cannot open without usable choices or while the write is frozen", async (t) => {
  const f = fixture(t);
  await flush();
  f.page.toggleCoupons();
  assert.equal(f.page.data.couponExpanded, false);
  f.page.data.coupons = [{ couponId: P }];
  for (const lock of [
    "submitting",
    "writeUnknown",
    "conflicted",
    "loading",
    "quoteLoading",
    "couponLoading",
  ]) {
    f.page.data[lock] = true;
    f.page.toggleCoupons();
    assert.equal(f.page.data.couponExpanded, false, lock);
    f.page.data[lock] = false;
  }
  f.page.toggleCoupons();
  assert.equal(f.page.data.couponExpanded, true);
  const key = f.memory.idempotencyKey;
  f.page.selectCoupon({ detail: { value: "" } });
  assert.equal(f.page.data.couponExpanded, false);
  assert.equal(f.memory.idempotencyKey, key);
  f.page.toggleCoupons();
  f.page.onHide();
  assert.equal(f.page.data.couponExpanded, false);
  f.page.toggleCoupons();
  assert.equal(f.page.data.couponExpanded, false);
});

test("older coupon reads cannot replace a newer selection catalogue", async () => {
  const reads = [];
  const page = createRegistrationConfirmPageDefinition({
    getMyCoupons: () => new Promise((resolve) => reads.push(resolve)),
  });
  page._active = true;
  page._draft = { presentation: { priceCents: 1000, activityTypeCode: "ai_roundtable" } };
  page.assertOwner = () => {};
  page.setData = (patch) => Object.assign(page.data, patch);
  const first = page.loadCoupons(),
    second = page.loadCoupons();
  const coupon = (id) => ({
    coupon_id: id,
    state: "available",
    usable: true,
    face_value_cents: 100,
    minimum_order_cents: 0,
    applicability: { scope_type: "activity_type", activity_type: "ai_roundtable" },
  });
  reads[1]({ items: [coupon(P)] });
  await second;
  reads[0]({ items: [coupon(O)] });
  await first;
  assert.deepEqual(
    page.data.coupons.map((c) => c.couponId),
    [P],
  );
  assert.equal(page.data.couponLoading, false);
});

const { createPoliciesPageDefinition } = require("../policies/index");
function readerFixture(api) {
  const page = createPoliciesPageDefinition(api);
  page._active = true;
  page.setData = (patch, complete) => {
    Object.assign(page.data, patch);
    if (complete) complete();
  };
  return page;
}
function publishedContact(version, content) {
  return {
    published_versions: [{ kind: "manual_contact", version }],
    manual_registration_contact_policy: { version, content },
  };
}

test("policy reader keeps the newest published text when requests finish out of order", async () => {
  const reads = [];
  const page = readerFixture({
    getPublicPolicies: () => new Promise((resolve) => reads.push(resolve)),
  });
  const first = page.loadPolicies(),
    second = page.loadPolicies();
  reads[1](publishedContact("v2", "新规则"));
  await second;
  reads[0](publishedContact("v1", "旧规则"));
  await first;
  assert.equal(page.data.contactVersion, "v2");
  assert.equal(page.data.contactText, "新规则");
  assert.equal(page.data.loading, false);
});

test("policy section links scroll after rendering and ignore arbitrary selectors", async (t) => {
  const scrolls = [],
    ticks = [];
  global.wx = {
    nextTick: (fn) => ticks.push(fn),
    pageScrollTo: (options) => scrolls.push(options.selector),
  };
  t.after(() => delete global.wx);
  const page = readerFixture({ getPublicPolicies: async () => publishedContact("v1", "规则") });
  page.onLoad({ section: "contact" });
  await flush();
  assert.deepEqual(scrolls, []);
  ticks.shift()();
  assert.deepEqual(scrolls, ["#policy-contact"]);
  page.jumpToSection({ currentTarget: { dataset: { section: "body,.private" } } });
  assert.equal(scrolls.length, 1);
});

test("leaving the policy reader cancels a deferred section jump and late response", async (t) => {
  const ticks = [];
  global.wx = { nextTick: (fn) => ticks.push(fn), pageScrollTo: () => assert.fail("late jump") };
  t.after(() => delete global.wx);
  const page = readerFixture({ getPublicPolicies: async () => publishedContact("v1", "规则") });
  page.onLoad({ section: "contact" });
  await flush();
  page.onUnload();
  ticks.shift()();
  let resolve;
  const late = readerFixture({
    getPublicPolicies: () =>
      new Promise((r) => {
        resolve = r;
      }),
  });
  const read = late.loadPolicies();
  late.onUnload();
  resolve(publishedContact("v2", "迟到规则"));
  await read;
  assert.equal(late.data.contactText, "");
});

test("versioned notice requires re-consent and sends the exact version only after agreement", async (t) => {
  const sent = [];
  const f = fixture(t, {
    createRegistration: async (session, payload) => {
      sent.push(JSON.parse(JSON.stringify(payload)));
      return { registration_id: R, session_id: S };
    },
  });
  await flush();
  f.detail.registration_notice = { version: 1, text: "携带电脑" };
  f.page.updateNotice({ detail: { value: ["notice"] } });
  await f.page.submitRegistration();
  assert.equal(sent.length, 0);
  assert.equal(f.page.data.noticeAcknowledged, false);
  f.page.updateNotice({ detail: { value: ["notice"] } });
  f.detail.registration_notice = { version: 2, text: "携带电脑" };
  await f.page.submitRegistration();
  assert.equal(
    sent.length,
    0,
    "a changed version requires new consent even when text is identical",
  );
  f.page.updateNotice({ detail: { value: ["notice"] } });
  await f.page.submitRegistration();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].notice_consent, { version: 2, agreed: true });
});

test("showing a refreshed same-text notice version clears earlier acknowledgement", async (t) => {
  const f = fixture(t);
  await flush();
  f.page.updateNotice({ detail: { value: ["notice"] } });
  assert.equal(f.page.data.noticeAcknowledged, true);
  f.detail.registration_notice = { version: 2, text: f.page.data.draft.activityNotice };
  await f.page.refreshPreparation();
  assert.equal(f.page.data.noticeAcknowledged, false);
  assert.equal(f.page.data.noticeExpanded, true);
});

test("checkout finds an applicable coupon on a later page and deduplicates it", async () => {
  const requests = [];
  const coupon = (id, activity_type) => ({
    coupon_id: id,
    state: "available",
    usable: true,
    face_value_cents: 100,
    minimum_order_cents: 0,
    applicability: { scope_type: "activity_type", activity_type },
  });
  const page = createRegistrationConfirmPageDefinition({
    getMyCoupons: async ({ cursor }) => {
      requests.push(cursor);
      return cursor
        ? { items: [coupon(P, "ai_roundtable"), coupon(P, "ai_roundtable")] }
        : { items: [coupon(O, "course")], next_cursor: "page-two" };
    },
  });
  page._active = true;
  page._draft = { presentation: { priceCents: 1000, activityTypeCode: "ai_roundtable" } };
  page.assertOwner = () => {};
  page.setData = (patch) => Object.assign(page.data, patch);
  await page.loadCoupons();
  assert.deepEqual(requests, ["", "page-two"]);
  assert.deepEqual(
    page.data.coupons.map((item) => item.couponId),
    [P],
  );
});

test("expired coupon falls back to a new quote without sending registration", async (t) => {
  const f = fixture(t, { price: 990 });
  await flush();
  f.page.data.coupons = [{ couponId: R }];
  f.page.selectCoupon({ detail: { value: R } });
  await flush();
  assert.equal(f.page.data.quote.payable_cents, 0);
  const discountedKey = f.page._draft.idempotencyKey;
  const validPreview = f.api.previewRegistration;
  f.api.previewRegistration = (id, payload) => {
    if (payload.coupon_id === R)
      throw Object.assign(new Error("expired coupon"), {
        statusCode: 409,
        body: { data: { reason: "registration_coupon_unavailable" } },
      });
    return validPreview(id, payload);
  };
  f.page.updateNotice({ detail: { value: ["notice"] } });
  await f.page.submitRegistration();
  assert.equal(f.page.data.conflicted, false);
  assert.equal(f.page.data.selectedCouponId, "");
  assert.equal(f.page.data.quote.payable_cents, 990);
  assert.match(f.page.data.couponNotice, /不可用/);
  assert.notEqual(f.page._draft.idempotencyKey, discountedKey);
  assert.equal(f.calls.filter(Array.isArray).length, 0);
  await f.page.submitRegistration();
  assert.equal(f.calls.filter(Array.isArray).length, 1);
});

test("a general quote conflict cannot silently drop the selected coupon", async (t) => {
  const f = fixture(t, { price: 990 });
  await flush();
  f.page.data.coupons = [{ couponId: R }];
  f.page.selectCoupon({ detail: { value: R } });
  await flush();
  const attempts = [];
  f.api.previewRegistration = (_id, payload) => {
    attempts.push(payload.coupon_id);
    throw { statusCode: 409, body: { data: { reason: "registration_facts_changed" } } };
  };
  f.page.updateNotice({ detail: { value: ["notice"] } });
  await f.page.submitRegistration();
  assert.deepEqual(attempts, [R]);
  assert.equal(f.page.data.conflicted, true);
  assert.equal(f.calls.filter(Array.isArray).length, 0);
});

test("coupon conflict during the write requires reconfirming the original price", async (t) => {
  const f = fixture(t, { price: 990 });
  await flush();
  f.page.data.coupons = [{ couponId: R }];
  f.page.selectCoupon({ detail: { value: R } });
  await flush();
  const write = f.api.createRegistration;
  let rejected = 0;
  f.api.createRegistration = async (...args) => {
    if (args[1].coupon_id === R) {
      rejected++;
      throw Object.assign(new Error("expired coupon"), {
        statusCode: 409,
        body: { data: { reason: "registration_coupon_unavailable" } },
      });
    }
    return write(...args);
  };
  f.page.updateNotice({ detail: { value: ["notice"] } });
  await f.page.submitRegistration();
  assert.equal(rejected, 1);
  assert.equal(f.page.data.writeUnknown, false);
  assert.equal(f.page.data.conflicted, false);
  assert.equal(f.page.data.quote.payable_cents, 990);
  assert.equal(f.calls.filter(Array.isArray).length, 0);
  await f.page.submitRegistration();
  assert.equal(f.calls.filter(Array.isArray).length, 1);
});

test("returning after a hidden pre-submit read restores the submit control", async (t) => {
  const f = fixture(t, { price: 990 });
  await flush();
  f.page.updateNotice({ detail: { value: ["notice"] } });
  const getDetail = f.api.getSessionDetail;
  let finish;
  f.api.getSessionDetail = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const pending = f.page.submitRegistration();
  f.page.onHide();
  finish(f.detail);
  await pending;
  assert.equal(f.calls.filter(Array.isArray).length, 0);
  f.api.getSessionDetail = getDetail;
  f.page.onShow();
  await flush();
  assert.equal(f.page.data.loading, false);
  assert.equal(f.page.data.submitting, false);
  await f.page.submitRegistration();
  assert.equal(f.calls.filter(Array.isArray).length, 1);
});
