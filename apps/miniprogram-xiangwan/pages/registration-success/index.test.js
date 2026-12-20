"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const {
  createRegistrationSuccessPageDefinition,
  optionalRegistrationId,
  sessionTimeText,
} = require("./index");
const ID = "22222222-2222-4222-8222-222222222222",
  P = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const flush = () => new Promise((r) => setImmediate(r));
function fixture(t, raw, api) {
  const owner = { principalId: P, generation: 1 };
  global.getApp = () => ({
    globalData: { apiBaseUrl: "https://api.xiangwanai.cn" },
    ensureAuthenticated: async () => {},
    getXiangwanAuthBinding: () => ({ ...owner }),
  });
  t.after(() => {
    delete global.getApp;
    delete global.wx;
  });
  const p = createRegistrationSuccessPageDefinition(
    api || { getMyRegistrationDetail: async () => raw },
  );
  p.data = { ...p.data };
  p.setData = (v) => {
    p.data = { ...p.data, ...v };
  };
  p.onLoad({ registration_id: ID, title: "不可信链接标题", session_title: "内部场次" });
  return { p, owner };
}
const success = () => ({
  registration: {
    registration_id: ID,
    instance_title: "服务端活动",
    session_title: "内部场次",
    participation_status: "confirmed",
    has_active_access: true,
    session_start_at: "2999-10-08T01:00:00Z",
    session_end_at: "2999-10-08T03:00:00Z",
    venue_name: "服务端地点",
  },
});
test("configured group poster displays only from the owned server response and clears on hide", async (t) => {
  const raw = success();
  raw.group_join_image_url = "/api/v1/xiangwan/covers/123456789abcdef0123456789abcdef0.png";
  const { p, owner } = fixture(t, raw);
  await flush();
  const expected = `https://api.xiangwanai.cn${raw.group_join_image_url}`;
  assert.equal(p.data.groupJoinImageUrl, expected);
  assert.equal(p.data.groupJoinConfigured, true);
  let previews = 0;
  global.wx = {
    previewImage: ({ current, urls }) => {
      previews++;
      assert.equal(current, expected);
      assert.deepEqual(urls, [expected]);
    },
  };
  p.previewGroupImage();
  assert.equal(previews, 0, "a closed sheet cannot preview the poster");
  await p.openGroupJoin();
  p.previewGroupImage();
  assert.equal(previews, 1);
  p.groupImageError({
    currentTarget: { dataset: { groupVersion: p.data.groupJoinImageVersion, url: expected } },
  });
  p.previewGroupImage();
  assert.equal(previews, 1, "a failed poster cannot be opened");
  assert.equal(p.data.groupJoinImageFailed, true);
  assert.equal(p.data.confirmed, true, "image failure must not hide registration success");
  owner.generation++;
  p.previewGroupImage();
  assert.equal(previews, 1, "account change cannot preview old group poster");
  assert.equal(p.data.groupJoinImageUrl, "");
  assert.equal(p.data.confirmed, false);
});
test("callbacks from a closed group sheet cannot resize or hide a reopened poster", async (t) => {
  const raw = success();
  raw.group_join_image_url = "/api/v1/xiangwan/covers/123456789abcdef0123456789abcdef0.png";
  const { p } = fixture(t, raw);
  await flush();
  await p.openGroupJoin();
  const posterEvent = (width, height) => ({
    currentTarget: {
      dataset: { groupVersion: p.data.groupJoinImageVersion, url: p.data.groupJoinImageUrl },
    },
    detail: { width, height },
  });
  const late = posterEvent(150, 750);
  p.closeGroupJoin();
  await p.openGroupJoin();
  assert.notEqual(p.data.groupJoinImageVersion, late.currentTarget.dataset.groupVersion);
  assert.equal(p.data.groupJoinImageUrl, late.currentTarget.dataset.url);
  p.groupImageLoaded(late);
  p.groupImageError(late);
  assert.equal(p._groupImageRatio, 0);
  assert.equal(p.data.groupJoinImageFailed, false);
  const current = posterEvent(300, 450);
  p.groupImageLoaded(current);
  assert.equal(p._groupImageRatio, 1.5);
  p.groupImageError(current);
  assert.equal(p._groupImageRatio, 0);
  assert.equal(p.data.groupJoinImageFailed, true);
});

for (const value of [
  undefined,
  "",
  "https://untrusted.example/qr.png",
  "http://api.xiangwanai.cn/qr.png",
  "javascript:alert(1)",
  "/api/v1/xiangwan/admin/private.png",
])
  test(`missing or unsupported group poster stays hidden: ${value}`, async (t) => {
    const raw = success();
    raw.group_join_image_url = value;
    const { p } = fixture(t, raw);
    await flush();
    assert.equal(p.data.confirmed, true);
    assert.equal(p.data.groupJoinImageUrl, "");
    assert.equal(p.data.groupJoinConfigured, false);
  });
test("a cancelled registration cannot display a group poster supplied in the response", async (t) => {
  const raw = success();
  raw.registration.participation_status = "cancelled";
  raw.group_join_image_url = "/api/v1/xiangwan/covers/123456789abcdef0123456789abcdef0.png";
  const { p } = fixture(t, raw);
  await flush();
  assert.equal(p.data.confirmed, false);
  assert.equal(p.data.groupJoinImageUrl, "");
});
test("late registration responses cannot restore a hidden group poster", async (t) => {
  let resolve;
  const { p } = fixture(t, success());
  await flush();
  const raw = success();
  raw.group_join_image_url = "/api/v1/xiangwan/covers/123456789abcdef0123456789abcdef0.png";
  const deferred = new Promise((r) => {
    resolve = r;
  });
  const late = createRegistrationSuccessPageDefinition({ getMyRegistrationDetail: () => deferred });
  late.setData = (v) => {
    late.data = { ...late.data, ...v };
  };
  late.onLoad({ registration_id: ID });
  await flush();
  late.onHide();
  resolve(raw);
  await flush();
  assert.equal(late.data.groupJoinImageUrl, "");
  assert.equal(late.data.confirmed, false);
});
test("success page uses fresh server registration facts and ignores link snapshots", async (t) => {
  const { p } = fixture(t, success());
  assert.equal(p.data.confirmed, false);
  await flush();
  assert.equal(p.data.confirmed, true);
  assert.equal(p.data.sessionTitle, "服务端活动");
  assert.equal(p.data.venue, "服务端地点");
});
for (const status of ["pending_payment", "cancelled"])
  test(`success page refuses ${status}`, async (t) => {
    const raw = success();
    raw.registration.participation_status = status;
    const { p } = fixture(t, raw);
    await flush();
    assert.equal(p.data.confirmed, false);
    assert.ok(p.data.errorMessage);
  });
test("payment unknown is never registration success", async (t) => {
  const raw = success();
  raw.registration.order = { payment_status: "unknown" };
  const { p } = fixture(t, raw);
  await flush();
  assert.equal(p.data.confirmed, false);
});
test("refund state is not registration success", async (t) => {
  const raw = success();
  raw.registration.refund = { status: "pending_manual" };
  const { p } = fixture(t, raw);
  await flush();
  assert.equal(p.data.confirmed, false);
});
test("a hidden success card clears its public snapshot and reloads on show", async (t) => {
  const { p } = fixture(t, success());
  p.onShow();
  await flush();
  p.onHide();
  assert.equal(p.data.confirmed, false);
  p.onShow();
  await flush();
  assert.equal(p.data.confirmed, true);
});
test("a valid registration can retry after a temporary read failure", async (t) => {
  let reads = 0;
  const { p } = fixture(t, null, {
    getMyRegistrationDetail: async () => {
      if (++reads === 1) throw new Error("暂时无法读取");
      return success();
    },
  });
  await flush();
  assert.ok(p.data.errorMessage);
  assert.equal(p.data.canRetry, true);
  p.retry();
  await flush();
  assert.equal(reads, 2);
  assert.equal(p.data.errorMessage, "");
  assert.equal(p.data.confirmed, true);
});

test("malformed registration identity does not read private APIs", () => {
  let reads = 0;
  const p = createRegistrationSuccessPageDefinition({
    getMyRegistrationDetail: async () => reads++,
  });
  p.setData = (v) => {
    p.data = { ...p.data, ...v };
  };
  p.onLoad({ registration_id: "invalid" });
  p.retry();
  assert.equal(p.data.canRetry, false);
  assert.equal(reads, 0);
  assert.equal(optionalRegistrationId("invalid"), "");
  assert.ok(p.data.errorMessage);
  assert.equal(sessionTimeText("bad", "bad"), "");
});

test("group sheet refreshes permissions, closes safely and never revives after a late response", async (t) => {
  let raw = success();
  raw.group_join_image_url = "/api/v1/xiangwan/covers/123456789abcdef0123456789abcdef0.png";
  const { p } = fixture(t, null, { getMyRegistrationDetail: async () => raw });
  await flush();
  await p.openGroupJoin();
  assert.equal(p.data.groupJoinVisible, true);
  assert.ok(p.data.groupJoinImageUrl);
  p.closeGroupJoin();
  assert.equal(p.data.groupJoinVisible, false);
  assert.equal(p.data.groupJoinImageUrl, "");
  raw = { ...raw, registration: { ...raw.registration, participation_status: "cancelled" } };
  await p.openGroupJoin();
  assert.equal(p.data.groupJoinImageUrl, "", "fresh cancellation must revoke group access");
  assert.ok(p.data.groupJoinError);
  assert.equal(p.data.confirmed, false, "fresh cancellation must also remove the success claim");
  assert.equal(p.data.groupJoinConfigured, false);
  assert.equal(p.data.groupJoinVisible, false);
  assert.ok(p.data.errorMessage);
  p.closeGroupJoin();
  let resolve;
  const late = fixture(t, null, {
    getMyRegistrationDetail: () =>
      new Promise((r) => {
        resolve = r;
      }),
  }).p;
  await flush();
  resolve(success());
  await flush();
  const opening = late.openGroupJoin();
  late.closeGroupJoin();
  resolve({
    ...success(),
    group_join_image_url: "/api/v1/xiangwan/covers/123456789abcdef0123456789abcdef0.png",
  });
  await opening;
  assert.equal(late.data.groupJoinVisible, false);
  assert.equal(late.data.groupJoinImageUrl, "");
});

test("success result for a different registration cannot supply a group poster", async (t) => {
  const raw = success();
  raw.registration.registration_id = P;
  raw.group_join_image_url = "/api/v1/xiangwan/covers/123456789abcdef0123456789abcdef0.png";
  const { p } = fixture(t, raw);
  await flush();
  assert.equal(p.data.confirmed, false);
  assert.equal(p.data.groupJoinImageUrl, "");
});

test("paid success preserves the exact order entry with the group sheet", async (t) => {
  const raw = success();
  raw.registration.order = { order_id: P, payment_status: "paid_confirmed" };
  raw.group_join_image_url = "/api/v1/xiangwan/covers/123456789abcdef0123456789abcdef0.png";
  const { p, owner } = fixture(t, raw);
  const navigations = [];
  global.wx = { navigateTo: (value) => navigations.push(value) };
  await flush();
  await p.openGroupJoin();
  assert.equal(p.data.groupJoinOrderId, P);
  p.openGroupOrder();
  assert.deepEqual(navigations, [{ url: `/pages/order-detail/index?order_id=${P}` }]);
  owner.generation++;
  p.openGroupOrder();
  assert.equal(navigations.length, 1);
  p.onHide();
  assert.equal(p.data.groupJoinOrderId, "");
});

test("group sheet sizes loaded images from their real ratio and ignores closed measurements", () => {
  const { measureGroupJoinBody } = require("../../utils/tdesign-feedback");
  const previousWx = global.wx;
  const callbacks = [];
  global.wx = {
    nextTick: (callback) => callback(),
    getWindowInfo: () => ({ windowHeight: 800 }),
    createSelectorQuery: () => ({
      select() {
        return this;
      },
      boundingClientRect() {
        return this;
      },
      exec(callback) {
        callbacks.push(callback);
      },
    }),
  };
  try {
    const p = {
      _active: true,
      _groupVersion: 1,
      data: { groupJoinVisible: true },
      setData(value) {
        this.data = { ...this.data, ...value };
      },
    };
    measureGroupJoinBody(p, { detail: { width: 600, height: 600 } });
    callbacks.shift()([
      { height: 220 },
      { height: 60 },
      { height: 100 },
      { width: 300, height: 140 },
    ]);
    assert.equal(p.data.groupJoinImageHeight, 300);
    assert.equal(
      p.data.groupJoinBodyHeight,
      380,
      "the QR must not be clipped to its pre-load height",
    );
    measureGroupJoinBody(p, { detail: { width: 600, height: 3000 } });
    callbacks.shift()([
      { height: 380 },
      { height: 60 },
      { height: 100 },
      { width: 300, height: 300 },
    ]);
    assert.equal(
      p.data.groupJoinBodyHeight,
      464,
      "a long poster must scroll while close stays visible",
    );
    measureGroupJoinBody(p);
    p._groupVersion++;
    const before = { ...p.data };
    callbacks.shift()([
      { height: 2000 },
      { height: 60 },
      { height: 100 },
      { width: 300, height: 300 },
    ]);
    assert.deepEqual(p.data, before);
  } finally {
    global.wx = previousWx;
  }
});
