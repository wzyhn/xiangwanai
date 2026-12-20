"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createSessionDetailPageDefinition } = require("./index");

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const SERIES_ID = "44444444-4444-4444-8444-444444444444";

test("registered activity group sheet reads exact owned facts and ignores closed or changed-account responses", async (t) => {
  const owner = { principalId: SERIES_ID, generation: 1 };
  const id = "66666666-6666-4666-8666-666666666666";
  global.getApp = () => ({
    globalData: { apiBaseUrl: "https://api.xiangwanai.cn" },
    getXiangwanAuthBinding: () => ({ ...owner }),
  });
  t.after(() => {
    delete global.getApp;
  });
  let raw = {
    registration: {
      registration_id: id,
      session_id: SESSION_ID,
      participation_status: "confirmed",
      has_active_access: true,
    },
    group_join_image_url: "/api/v1/xiangwan/covers/123456789abcdef0123456789abcdef0.png",
  };
  let reads = 0;
  let resolve;
  let deferred = false;
  const page = createSessionDetailPageDefinition({
    getMyRegistrationDetail: async (requested) => {
      assert.equal(requested, id);
      reads++;
      return deferred
        ? new Promise((r) => {
            resolve = r;
          })
        : raw;
    },
  });
  attachPageRuntime(page);
  page._active = true;
  page._sessionId = SESSION_ID;
  page._registrationOwner = { ...owner };
  page.data.currentRegistrationId = id;
  page.data.currentRegistrationState = "pending_payment";
  await page.openGroupJoin();
  assert.equal(reads, 0, "unpaid users cannot open a group sheet");
  page.data.currentRegistrationState = "registered";
  await page.openGroupJoin();
  assert.equal(page.data.groupJoinVisible, true);
  assert.ok(page.data.groupJoinImageUrl);
  const oldImageEvent = {
    currentTarget: {
      dataset: { groupVersion: page.data.groupJoinImageVersion, url: page.data.groupJoinImageUrl },
    },
    detail: { width: 200, height: 1000 },
  };
  page.closeGroupJoin();
  raw.group_join_image_url = "/api/v1/xiangwan/covers/9876543210fedcba9876543210fedcba.png";
  await page.openGroupJoin();
  page.groupImageLoaded(oldImageEvent);
  page.groupImageError(oldImageEvent);
  assert.equal(page._groupImageRatio, 0);
  assert.equal(page.data.groupJoinImageFailed, false);
  assert.ok(page.data.groupJoinImageUrl.endsWith(raw.group_join_image_url));
  page.closeGroupJoin();
  raw.registration.session_id = SERIES_ID;
  await page.openGroupJoin();
  assert.equal(page.data.groupJoinImageUrl, "", "another Session cannot supply the group poster");
  assert.ok(page.data.groupJoinError);
  raw.registration.session_id = SESSION_ID;
  deferred = true;
  const opening = page.openGroupJoin();
  page.closeGroupJoin();
  resolve(raw);
  await opening;
  assert.equal(page.data.groupJoinVisible, false);
  assert.equal(page.data.groupJoinImageUrl, "");
  const changed = page.openGroupJoin();
  owner.generation++;
  resolve(raw);
  await changed;
  assert.equal(page.data.groupJoinImageUrl, "");
  assert.ok(page.data.groupJoinError);
  page.onHide();
  assert.equal(page.data.groupJoinVisible, false);
  assert.equal(page.data.currentRegistrationId, "");
});

test("leader sheet fits short content, bounds long content and ignores measurements after close", (t) => {
  const previousWx = global.wx;
  t.after(() => {
    global.wx = previousWx;
  });
  const measurements = [];
  global.wx = {
    nextTick(callback) {
      callback();
    },
    getWindowInfo() {
      return { windowWidth: 375, windowHeight: 800 };
    },
    createSelectorQuery() {
      return {
        select() {
          return this;
        },
        boundingClientRect() {
          return this;
        },
        exec(callback) {
          measurements.push(callback);
        },
      };
    },
  };
  const page = createSessionDetailPageDefinition();
  page.setData = function (patch, callback) {
    this.data = { ...this.data, ...patch };
    if (callback) callback();
  };
  page.data.detail = { leaders: [{ displayName: "本场伙伴", tags: [], description: "介绍" }] };
  const open = () => page.openLeader({ currentTarget: { dataset: { index: 0, revision: 0 } } });
  const rects = (height) => [{ height }, { height: 60 }];
  open();
  measurements.shift()(rects(120));
  assert.equal(
    page.data.leaderBodyHeight,
    120,
    "short descriptions must not leave a tall blank frame",
  );
  open();
  measurements.shift()(rects(4000));
  assert.ok(
    page.data.leaderBodyHeight > 0 && page.data.leaderBodyHeight < 600,
    "long descriptions must leave room for the header and close action",
  );
  open();
  const lateMeasurement = measurements.shift();
  page.closeLeader();
  lateMeasurement(rects(4000));
  assert.equal(page.data.selectedLeader, null);
  assert.equal(page.data.leaderBodyHeight, 0, "a late measurement must not revive a closed sheet");
});

test("leader popup uses only the selected current identity and preserves the detail page", () => {
  const page = createSessionDetailPageDefinition();
  attachPageRuntime(page);
  const leader = {
    displayName: "小禾",
    roleLabel: "主持人",
    description: "仅本期说明",
    tags: ["本场标签"],
    avatarUrl: "https://example.com/a.png",
    avatarText: "禾",
  };
  page.data.detail = { leaders: [leader], sessionId: SESSION_ID };
  const open = () => page.openLeader({ currentTarget: { dataset: { index: 0, revision: 0 } } });
  open();
  assert.deepEqual(page.data.selectedLeader, leader);
  const oldAvatar = page.data.leaderAvatarVersion;
  page.closeLeader();
  open();
  const avatarError = (revision) =>
    page.onSelectedLeaderAvatarError({
      currentTarget: { dataset: { revision, url: leader.avatarUrl } },
    });
  avatarError(oldAvatar);
  assert.equal(page.data.selectedLeader.avatarUrl, leader.avatarUrl);
  avatarError(page.data.leaderAvatarVersion);
  assert.equal(page.data.selectedLeader.avatarUrl, "");
  assert.equal(page.data.detail.leaders[0].avatarUrl, leader.avatarUrl);
  page.closeLeader();
  assert.equal(page.data.selectedLeader, null);
  page.openLeader({ currentTarget: { dataset: { index: -1, revision: 0 } } });
  assert.equal(page.data.selectedLeader, null);
  assert.equal(page.data.detail.sessionId, SESSION_ID);
});

test("image group failure preserves siblings, preview order and explicit link copying", () => {
  const previousWx = global.wx;
  const previews = [],
    copies = [];
  global.wx = {
    previewImage(value) {
      previews.push(value);
    },
    setClipboardData(value) {
      copies.push(value.data);
    },
  };
  try {
    const page = createSessionDetailPageDefinition();
    attachPageRuntime(page);
    page._active = true;
    page.data.detailRenderVersion = 5;
    page.data.detail = {
      contentBlocks: [
        {
          type: "image",
          images: [
            { imageUrl: "https://example.com/a.png", caption: "A" },
            { imageUrl: "https://example.com/b.png", caption: "B" },
          ],
        },
        { type: "link", title: "资料", url: "https://example.com/docs" },
        { type: "title", title: "继续阅读" },
      ],
    };
    const imageEvent = (imageIndex, overrides = {}) => ({
      currentTarget: {
        dataset: {
          revision: 5,
          blockIndex: 0,
          imageIndex,
          imageUrl: page.data.detail.contentBlocks[0].images[imageIndex].imageUrl,
          ...overrides,
        },
      },
    });
    page.onContentBlockImageError(imageEvent(0, { revision: 3 }));
    page.previewContentImages(imageEvent(0, { revision: 3 }));
    assert.notEqual(page.data.detail.contentBlocks[0].images[0].failed, true);
    assert.equal(previews.length, 0);
    page.onContentBlockImageError(imageEvent(0));
    assert.equal(page.data.detail.contentBlocks[0].images[0].imageUrl, "https://example.com/a.png");
    assert.equal(page.data.detail.contentBlocks[0].images[0].failed, true);
    assert.equal(page.data.detail.contentBlocks[0].images[1].imageUrl, "https://example.com/b.png");
    page.previewContentImages(imageEvent(1));
    assert.deepEqual(
      { current: previews[0].current, urls: previews[0].urls },
      {
        current: "https://example.com/b.png",
        urls: ["https://example.com/b.png"],
      },
    );
    assert.equal(copies.length, 0);
    page.retryContentImage(imageEvent(0));
    assert.equal(page.data.detail.contentBlocks[0].images[0].failed, false);
    assert.equal(page.data.detail.contentBlocks[0].images[0].caption, "A");
    page.previewContentImages(imageEvent(0));
    assert.deepEqual(previews[1].urls, ["https://example.com/a.png", "https://example.com/b.png"]);
    page.onContentBlockImageError(imageEvent(0, { imageUrl: "https://example.com/old.png" }));
    assert.equal(
      page.data.detail.contentBlocks[0].images[0].failed,
      false,
      "late error from a replaced image is ignored",
    );
    page._active = false;
    page.onContentBlockImageError(imageEvent(0));
    assert.equal(
      page.data.detail.contentBlocks[0].images[0].failed,
      false,
      "hidden pages ignore late image errors",
    );
    page._active = true;
    page.copyContentLink({ currentTarget: { dataset: { blockIndex: 1, revision: 3 } } });
    assert.equal(
      copies.length,
      0,
      "an outdated link cannot copy the latest link at the same position",
    );
    page.copyContentLink({ currentTarget: { dataset: { blockIndex: 1, revision: 5 } } });
    assert.deepEqual(copies, ["https://example.com/docs"]);
    assert.equal(page.data.detail.contentBlocks[2].title, "继续阅读");
  } finally {
    global.wx = previousWx;
  }
});

for (const action of ["image", "map"]) {
  test(`${action} failure gives feedback without changing the activity or leaking a late error`, (t) => {
    const callbacks = [],
      messages = [];
    global.wx = {
      previewImage: (options) => callbacks.push(options),
      openLocation: (options) => callbacks.push(options),
    };
    t.after(() => {
      delete global.wx;
    });
    const page = createSessionDetailPageDefinition();
    attachPageRuntime(page);
    page._active = true;
    page.selectComponent = () => ({ show: ({ message }) => messages.push(message) });
    const detail = {
      canOpenLocation: true,
      latitude: 39.1,
      longitude: 117.2,
      venue: "测试场地",
      address: "测试地址",
      contentBlocks: [{ type: "image", images: [{ imageUrl: "https://example.com/a.png" }] }],
    };
    page.data.detail = detail;
    if (action === "map") page.openLocation();
    else
      page.previewContentImages({
        currentTarget: {
          dataset: {
            revision: 0,
            blockIndex: 0,
            imageIndex: 0,
            imageUrl: "https://example.com/a.png",
          },
        },
      });
    assert.equal(callbacks.length, 1);
    callbacks[0].fail?.({ errMsg: "native capability unavailable" });
    assert.equal(messages.length, 1);
    assert.match(messages[0], /地图|图片/);
    assert.equal(page.data.detail, detail);
    page._active = false;
    callbacks[0].fail({ errMsg: "late failure" });
    assert.equal(messages.length, 1, "leaving the page suppresses late feedback");
  });
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function attachPageRuntime(page) {
  page.data = { ...page.data };
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };
}

test("session detail refreshes on foreground without duplicating its initial request", async () => {
  let calls = 0;
  const page = createSessionDetailPageDefinition({
    async getSessionDetail() {
      calls += 1;
      return {
        session_id: SESSION_ID,
        session_title: calls === 1 ? "第一版" : "服务端更新版",
        price_cents: 0,
        delivery: { mode: "online" },
        display: {},
        cta: {},
      };
    },
  });
  attachPageRuntime(page);

  page.onLoad({ session_id: SESSION_ID });
  page.onShow();
  await flush();
  await flush();
  assert.equal(calls, 1, "initial onShow must not duplicate the onLoad request");

  page.onShow();
  await flush();
  await flush();

  assert.equal(calls, 2);
  assert.equal(page.data.detail.title, "服务端更新版");
});

test("session detail rechecks authority before opening a registration form", async (t) => {
  const navigations = [];
  let calls = 0;
  global.wx = {
    navigateTo(options) {
      navigations.push(options);
    },
  };
  t.after(() => delete global.wx);
  const page = createSessionDetailPageDefinition({
    async getSessionDetail() {
      calls += 1;
      return {
        session_id: SESSION_ID,
        registration_start_at: "2026-09-10T07:00:00Z",
        registration_end_at: calls === 1 ? "2999-09-19T07:00:00Z" : "2026-09-19T07:00:00Z",
        session_start_at: "2999-09-20T07:01:00Z",
        session_end_at: "2999-09-21T07:01:00Z",
        price_cents: 0,
        display: { state: "open", registration_allowed: true, sellable_capacity: 3 },
        cta: { action: "start_registration", label: "register_now", enabled: true },
      };
    },
  });
  attachPageRuntime(page);

  page.onLoad({ session_id: SESSION_ID });
  await flush();
  await flush();
  assert.equal(page.data.detail.registrationReady, true);

  await page.startRegistration();

  assert.equal(calls, 2);
  assert.deepEqual(navigations, []);
  assert.equal(page.data.detail.state, "closed");
  assert.equal(page.data.detail.registrationNotice, "报名已截止，活动尚未开始。");
});

test("session detail finds an existing registration across pages and opens its detail", async (t) => {
  const navigations = [];
  global.getApp = () => ({
    weconqAuth: { hasValidSession: () => true },
    getXiangwanAuthBinding: () => ({ principalId: SERIES_ID, generation: 1 }),
  });
  global.wx = {
    navigateTo(options) {
      navigations.push(options);
    },
  };
  t.after(() => {
    delete global.getApp;
    delete global.wx;
  });
  let registrationCalls = 0;
  const page = createSessionDetailPageDefinition({
    async getSessionDetail() {
      return {
        session_id: SESSION_ID,
        price_cents: 0,
        delivery: { mode: "online" },
        display: { state: "open", registration_allowed: true },
        cta: { action: "start_registration", enabled: true },
      };
    },
    async getMyRegistrations({ cursor }) {
      registrationCalls += 1;
      if (!cursor) return { items: [], next_cursor: "page-2" };
      return {
        items: [
          {
            registration_id: "66666666-6666-4666-8666-666666666666",
            session_id: SESSION_ID,
            state: "registered",
          },
        ],
        next_cursor: "",
      };
    },
  });
  attachPageRuntime(page);
  page.onLoad({ session_id: SESSION_ID });
  await flush();
  await flush();
  assert.equal(registrationCalls, 2);
  assert.equal(page.data.alreadyRegistered, true);
  assert.equal(page.data.detail.ctaLabel, "已报名");
  await page.startRegistration();
  assert.deepEqual(navigations, []);
  page.openExistingRegistration();
  assert.deepEqual(navigations, [
    {
      url: "/pages/registration-detail/index?registration_id=66666666-6666-4666-8666-666666666666",
    },
  ]);
});

test("session detail opens an authoritative offline coordinate in WeChat maps", (t) => {
  const calls = [];
  global.wx = {
    openLocation(options) {
      calls.push(options);
    },
  };
  t.after(() => {
    delete global.wx;
  });
  const page = createSessionDetailPageDefinition({});
  attachPageRuntime(page);
  page.data.detail = {
    canOpenLocation: true,
    latitude: 39.1,
    longitude: 117.2,
    venue: "海河实验室",
    title: "AI 共创夜",
    address: "天津市河西区创新路 18 号",
  };

  page.openLocation();

  assert.deepEqual(
    calls.map(({ fail, ...options }) => options),
    [
      {
        latitude: 39.1,
        longitude: 117.2,
        name: "海河实验室",
        address: "天津市河西区创新路 18 号",
      },
    ],
  );
});

test("address copy is available only for the current offline activity", (t) => {
  const originalWx = global.wx;
  const values = [];
  global.wx = { setClipboardData: ({ data }) => values.push(data) };
  t.after(() => {
    global.wx = originalWx;
  });
  const page = createSessionDetailPageDefinition({});
  attachPageRuntime(page);
  page._active = true;
  page.data.detail = { deliveryMode: "offline", address: "天津市河西区创新路 18 号" };
  page.copyLocationAddress();
  page.data.detail = { deliveryMode: "online", address: "旧地址" };
  page.copyLocationAddress();
  page._active = false;
  page.data.detail = { deliveryMode: "offline", address: "已关闭页面的地址" };
  page.copyLocationAddress();
  assert.deepEqual(values, ["天津市河西区创新路 18 号"]);
});

test("session detail degrades failed media and routes previous review by instance id", (t) => {
  const navigations = [];
  global.wx = {
    navigateTo(options) {
      navigations.push(options);
    },
  };
  t.after(() => {
    delete global.wx;
  });
  const page = createSessionDetailPageDefinition({});
  attachPageRuntime(page);
  page._active = true;
  page.data.detail = {
    coverImageUrl: "https://api.example.com/api/v1/xiangwan/covers/c-1.webp",
    leaders: [
      {
        displayName: "陆远",
        avatarUrl: "https://api.example.com/api/v1/xiangwan/avatars/lu.webp",
      },
    ],
    contentBlocks: [
      { type: "image", imageUrl: "https://api.example.com/api/v1/xiangwan/content/c-1.webp" },
    ],
    previousReview: {
      instanceId: SESSION_ID,
      imageUrls: [
        "https://api.example.com/api/v1/xiangwan/reviews/r-1.webp",
        "https://api.example.com/api/v1/xiangwan/reviews/r-2.webp",
        "https://api.example.com/api/v1/xiangwan/reviews/r-3.webp",
      ],
    },
  };

  page.onDetailCoverError();
  assert.equal(page.data.detail.coverImageUrl, "");
  assert.equal(page.data.detailCoverFailed, true);

  const leaderUrl = page.data.detail.leaders[0].avatarUrl;
  const leaderAvatarError = (index, revision, url) =>
    page.onLeaderAvatarError({ currentTarget: { dataset: { index, revision, url } } });
  leaderAvatarError(0, -1, leaderUrl);
  leaderAvatarError(0, 0, "https://example.com/replaced.webp");
  assert.equal(page.data.detail.leaders[0].avatarUrl, leaderUrl);
  leaderAvatarError(0, 0, leaderUrl);
  assert.equal(page.data.detail.leaders[0].avatarUrl, "");
  leaderAvatarError(9, 0, leaderUrl);
  assert.equal(page.data.detail.leaders.length, 1, "out-of-range avatar errors are ignored");

  const image = {
    currentTarget: {
      dataset: {
        revision: 0,
        blockIndex: 0,
        imageUrl: page.data.detail.contentBlocks[0].imageUrl,
      },
    },
  };
  page.onContentBlockImageError(image);
  assert.equal(
    page.data.detail.contentBlocks[0].imageUrl,
    "https://api.example.com/api/v1/xiangwan/content/c-1.webp",
  );
  assert.equal(page.data.detail.contentBlocks[0].failed, true);
  page.retryContentImage(image);
  assert.equal(page.data.detail.contentBlocks[0].failed, false);

  const [first, second, third] = page.data.detail.previousReview.imageUrls;
  const reviewImageError = (url, instanceId = SESSION_ID, revision = 0) => {
    page.onPreviousReviewImageError({ currentTarget: { dataset: { url, instanceId, revision } } });
  };
  reviewImageError(first, SESSION_ID, -1);
  assert.deepEqual(page.data.detail.previousReview.imageUrls, [first, second, third]);
  reviewImageError(first);
  reviewImageError(second, "96dd41ac-e53c-4d31-bd2c-1f1248a9d540");
  assert.deepEqual(page.data.detail.previousReview.imageUrls, [second, third]);
  reviewImageError(second);
  assert.deepEqual(page.data.detail.previousReview.imageUrls, [third]);

  page.openPreviousReview();
  assert.deepEqual(navigations, [
    { url: `/pages/activity-review/index?instance_id=${SESSION_ID}` },
  ]);
  page.data.detail.previousReview.sessionId = "96dd41ac-e53c-4d31-bd2c-1f1248a9d540";
  page.openPreviousReview();
  assert.equal(navigations[1].url, `/pages/activity-review/index?instance_id=${SESSION_ID}`);
  reviewImageError(third);
  assert.deepEqual(page.data.detail.previousReview.imageUrls, []);
  page.openPreviousReview();
  assert.equal(navigations[2].url, `/pages/activity-review/index?instance_id=${SESSION_ID}`);
});

test("session detail authenticates only after an explicit favorite action", async (t) => {
  let loginCalls = 0;
  const favoriteCalls = [];
  global.getApp = () => ({
    runtimeReady: Promise.resolve(),
    async ensureAuthenticated() {
      loginCalls += 1;
    },
  });
  t.after(() => delete global.getApp);
  const page = createSessionDetailPageDefinition({
    async getSessionDetail() {
      return {
        series_id: SERIES_ID,
        session_id: SESSION_ID,
        session_title: "AI 共创夜",
        price_cents: 0,
        delivery: { mode: "online" },
        display: {},
        cta: {},
      };
    },
    async setSeriesFavorite(seriesId, favorited) {
      favoriteCalls.push({ seriesId, favorited });
      return { series_id: seriesId, favorited };
    },
  });
  attachPageRuntime(page);

  page.onLoad({ session_id: SESSION_ID });
  await flush();
  assert.equal(loginCalls, 0, "anonymous detail load must not trigger login");

  await page.favoriteSeries();

  assert.equal(loginCalls, 1);
  assert.deepEqual(favoriteCalls, [{ seriesId: SERIES_ID, favorited: true }]);
  assert.equal(page.data.favoriteSaved, true);
});
