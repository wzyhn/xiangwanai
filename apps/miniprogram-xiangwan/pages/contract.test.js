"use strict";

const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const ROOT = path.resolve(__dirname, "..");

test("interactive controls use TDesign and native media capabilities stay available", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "app.json"), "utf8"));
  for (const page of manifest.pages) {
    const template = fs.readFileSync(path.join(ROOT, `${page}.wxml`), "utf8");
    const source = fs.readFileSync(path.join(ROOT, `${page}.js`), "utf8");
    assert.doesNotMatch(
      template,
      /<(?:button|input|textarea|checkbox|checkbox-group|radio|radio-group)(?:\s|>)/,
      page,
    );
    assert.doesNotMatch(source, /wx\.(?:showModal|showToast)\(/, page);
  }
  assert.match(
    fs.readFileSync(path.join(ROOT, "pages/my-profile/index.wxml"), "utf8"),
    /<t-button[^>]*open-type="chooseAvatar"/s,
  );
  assert.match(
    fs.readFileSync(path.join(ROOT, "pages/session-detail/index.wxml"), "utf8"),
    /<t-button[^>]*open-type="share"/s,
  );
});

test("shared review media render with the current activity or work revision", () => {
  const template = fs.readFileSync(
    path.join(ROOT, "features/past-activities/review-documents.wxml"),
    "utf8",
  );
  assert.doesNotMatch(template, /<image\b/);
  assert.match(
    template,
    /<t-image\b[^>]*data-revision="\{\{imageRevision\}\}"[^>]*bindtap="previewReviewImage"[^>]*binderror="handleMediaError"/,
  );
  assert.match(template, /wx:for="\{\{\[reviewRenderVersion\]\}\}"\s+wx:for-item="imageRevision"/);

  for (const tag of ["video", "audio"]) {
    assert.match(
      template.match(new RegExp(`<${tag}\\b[^>]*>`))?.[0] || "",
      /data-revision="\{\{reviewRenderVersion\}\}"[^>]*binderror="handleMediaError"/,
    );
  }
  const retries = template.match(/<t-button\b[^>]*bindtap="retryMedia"[^>]*>/g);
  assert.equal(retries?.length, 2);
  for (const retry of retries) assert.match(retry, /data-revision="\{\{reviewRenderVersion\}\}"/);

  for (const page of ["activity-review", "work-detail"]) {
    const pagePath = path.join(ROOT, "pages", page, "index");
    assert.match(
      fs.readFileSync(`${pagePath}.wxml`, "utf8"),
      /<template is="resource-documents"[^>]*\breviewRenderVersion:reviewRenderVersion\b/,
    );
    assert.equal(
      JSON.parse(fs.readFileSync(`${pagePath}.json`, "utf8")).usingComponents["t-image"],
      "/miniprogram_npm/tdesign-miniprogram/image/image",
    );
  }
});

test("TDesign dialogs resolve once, reject reentry and discard callbacks from rendered data", () => {
  const { showPageDialog, resolvePageDialog } = require("../utils/tdesign-feedback");
  const page = {
    data: {},
    setData(value) {
      Object.assign(this.data, value);
    },
  };
  const decisions = [];
  assert.equal(
    showPageDialog(page, { title: "取消报名", success: (value) => decisions.push(value) }),
    true,
  );
  assert.equal(
    showPageDialog(page, {
      title: "覆盖",
      success() {
        throw new Error("replaced");
      },
    }),
    false,
  );
  assert.equal(page.data.uiDialog.title, "取消报名");
  assert.doesNotMatch(JSON.stringify(page.data), /success/);
  resolvePageDialog(page, false);
  resolvePageDialog(page, true);
  assert.deepEqual(decisions, [{ confirm: false, cancel: true }]);
  assert.equal(page.data.uiDialog, null);
  assert.equal(showPageDialog(page, { success: (value) => decisions.push(value) }), true);
  resolvePageDialog(page, true);
  assert.deepEqual(decisions[1], { confirm: true, cancel: false });
});

test("leaving a page cancels pending TDesign decisions and late confirm cannot authorize a write", () => {
  const { showPageDialog } = require("../utils/tdesign-feedback");
  for (const [name, factory] of [
    ["registration-detail", "createRegistrationDetailPageDefinition"],
    ["my-favorites", "createMyFavoritesPageDefinition"],
    ["order-detail", "createOrderDetailPageDefinition"],
    ["host-application", "createHostApplicationPageDefinition"],
  ]) {
    const page = require(`./${name}/index`)[factory]();
    page.setData = (changes) => Object.assign(page.data, changes);
    let decision;
    showPageDialog(page, {
      success: (value) => {
        decision = value;
      },
    });
    page.onHide();
    page.confirmPageDialog();
    assert.deepEqual(decision, { confirm: false, cancel: true }, name);
    assert.equal(page.data.uiDialog, null, name);
  }
});

test("all conditional page directives use evaluated WXML expressions", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "app.json"), "utf8"));
  for (const page of manifest.pages) {
    const source = fs.readFileSync(path.join(ROOT, `${page}.wxml`), "utf8");
    for (const match of source.matchAll(/wx:(?:if|elif)="([^"]*)"/g))
      assert.match(
        match[1],
        /^\{\{[\s\S]+\}\}$/,
        `${page}: conditional must evaluate, not render a literal`,
      );
  }
});

const paginatedPages = [
  ["index", "createHomePageDefinition", "loadHome", "getHomeSessions", "cards"],
  [
    "past-activities",
    "createPastActivitiesPageDefinition",
    "loadPastActivities",
    "getPastActivities",
    "items",
  ],
  ["people", "createPeoplePageDefinition", "loadPeople", "getPeople", "items"],
  [
    "my-registrations",
    "createMyRegistrationsPageDefinition",
    "loadRegistrations",
    "getMyRegistrations",
    "items",
  ],
  ["my-coupons", "createMyCouponsPageDefinition", "loadCoupons", "getMyCoupons", "items"],
  ["my-favorites", "createMyFavoritesPageDefinition", "loadFavorites", "getMyFavorites", "items"],
];

test("TDesign status tabs request their selected value without a dataset or duplicate reload", () => {
  for (const [name, factory, load] of paginatedPages.filter(([name]) =>
    ["my-orders", "my-registrations", "my-coupons"].includes(name),
  )) {
    const page = require(`./${name}/index`)[factory]();
    page.setData = (changes) => Object.assign(page.data, changes);
    const selected = page.data.stateFilters[1].value;
    let calls = 0;
    page[load] = (append) => {
      assert.equal(append, false);
      calls++;
    };
    page.selectState({ detail: { value: selected } });
    page.selectState({ detail: { value: selected } });
    assert.equal(page.data.activeState, selected, name);
    assert.equal(calls, 1, name);
  }
});

for (const [name, factory, load, read, field] of paginatedPages) {
  test(`${name}: failed pagination retains cards and cursor, pauses auto retry and retries the same page`, async (t) => {
    const calls = [];
    let failing = true;
    const api = {
      [read]: async (query) => {
        calls.push(query.cursor);
        if (failing) throw new Error("network unavailable");
        return { cards: [], items: [], next_cursor: "after-retry" };
      },
    };
    const page = require(`./${name}/index`)[factory](api);
    page.setData = (values) => {
      Object.assign(page.data, values);
    };
    page._active = true;
    if (name.startsWith("my-")) {
      const app = {
        globalData: { principalId: "11111111-1111-4111-8111-111111111111" },
        weconqAuth: { hasValidSession: () => true },
      };
      const previous = global.getApp;
      global.getApp = () => app;
      t.after(() => {
        if (previous) global.getApp = previous;
        else delete global.getApp;
      });
      require("../utils/owned-list").beginOwnedListRead(page, app);
    }
    page.data.loading = false;
    const retained = [
      {
        sessionId: "session",
        instanceId: "instance",
        peopleId: "person",
        orderId: "order",
        registrationId: "registration",
        couponId: "coupon",
        seriesId: "series",
      },
    ];
    page.data[field] = retained;
    page.data.nextCursor = "same-page";
    await page[load](true);
    assert.deepEqual(page.data[field], retained);
    assert.equal(page.data.nextCursor, "same-page");
    assert.ok(page.data.loadMoreError);
    assert.equal(page.data.errorMessage, "");
    page.onReachBottom();
    assert.deepEqual(calls, ["same-page"]);
    failing = false;
    await page.retryMore();
    assert.deepEqual(calls, ["same-page", "same-page"]);
    assert.equal(page.data.loadMoreError, "");
    assert.equal(page.data.loadingMore, false);
    assert.equal(page.data.nextCursor, "after-retry");
    page.data.loading = true;
    await page[load](true);
    assert.equal(calls.length, 2, "pagination cannot supersede an in-flight refresh");
  });
}

for (const [name, factory, load, read] of paginatedPages.filter(([name]) =>
  name.startsWith("my-"),
)) {
  test(`${name}: account changes discard cards and old cursor even when refresh fails`, async (t) => {
    let principalId = "11111111-1111-4111-8111-111111111111";
    let generation = 1;
    const app = {
      weconqAuth: { hasValidSession: () => true },
      getXiangwanAuthBinding: () => ({ principalId, generation }),
    };
    const previous = global.getApp;
    global.getApp = () => app;
    t.after(() => {
      if (previous) global.getApp = previous;
      else delete global.getApp;
    });
    let failing = false;
    const cursors = [];
    const page = require(`./${name}/index`)[factory]({
      [read]: async (query) => {
        cursors.push(query.cursor);
        if (failing) throw new Error("offline");
        return { items: [], next_cursor: "owner-a-cursor" };
      },
    });
    page.setData = (patch) => Object.assign(page.data, patch);
    page._active = true;
    await page[load](false);
    page.data.items = [{ title: "原账号私有记录" }];
    failing = true;
    principalId = "22222222-2222-4222-8222-222222222222";
    await page[load](true);
    assert.deepEqual(page.data.items, []);
    assert.equal(page.data.nextCursor, "");
    assert.deepEqual(cursors, ["", ""], "never send another account's pagination cursor");
    // The same principal after a new authentication lifetime is also isolated.
    page.data.items = [{ title: "上次登录的数据" }];
    page.data.nextCursor = "previous-generation";
    generation++;
    await page[load](false);
    assert.deepEqual(page.data.items, []);
    assert.equal(page.data.nextCursor, "");
  });

  test(`${name}: late response after account change is discarded without clearing the new owner's state`, async (t) => {
    let principalId = "11111111-1111-4111-8111-111111111111";
    const app = {
      weconqAuth: { hasValidSession: () => true },
      getXiangwanAuthBinding: () => ({ principalId, generation: 1 }),
    };
    const previous = global.getApp;
    global.getApp = () => app;
    t.after(() => {
      if (previous) global.getApp = previous;
      else delete global.getApp;
    });
    let release;
    let calls = 0;
    const page = require(`./${name}/index`)[factory]({
      [read]: async () => {
        if (++calls === 1)
          return new Promise((resolve) => {
            release = resolve;
          });
        return { items: [], next_cursor: "owner-b-cursor" };
      },
    });
    page.setData = (patch) => Object.assign(page.data, patch);
    page._active = true;
    const oldRequest = page[load](false);
    principalId = "22222222-2222-4222-8222-222222222222";
    await page[load](false);
    page.data.items = [{ title: "当前账号记录" }];
    release({ items: [], next_cursor: "owner-a-cursor" });
    await oldRequest;
    assert.deepEqual(page.data.items, [{ title: "当前账号记录" }]);
    assert.equal(page.data.nextCursor, "owner-b-cursor");
    assert.equal(page.data.errorMessage, "");
  });
}

for (const [name, factory, load, read] of paginatedPages.filter(([name]) =>
  name.startsWith("my-"),
)) {
  test(`${name}: authorization rejection clears private cards and gives a first-page error`, async (t) => {
    const app = {
      globalData: { principalId: "11111111-1111-4111-8111-111111111111" },
      weconqAuth: { hasValidSession: () => true },
    };
    const previous = global.getApp;
    global.getApp = () => app;
    t.after(() => {
      if (previous) global.getApp = previous;
      else delete global.getApp;
    });
    for (const statusCode of [401, 403]) {
      const page = require(`./${name}/index`)[factory]({
        [read]: async () => {
          throw Object.assign(new Error("access rejected"), { statusCode });
        },
      });
      page.setData = (patch) => Object.assign(page.data, patch);
      page._active = true;
      require("../utils/owned-list").beginOwnedListRead(page, app);
      page.data.items = [{ title: "已撤销权限的记录" }];
      page.data.nextCursor = "retained-cursor";
      await page[load](true);
      assert.deepEqual(page.data.items, []);
      assert.equal(page.data.nextCursor, "");
      assert.equal(page.data.needsLogin, statusCode === 401);
      assert.ok(page.data.errorMessage);
      assert.equal(page.data.loadMoreError, "");
    }
  });
}

for (const [name, factory, load, read] of paginatedPages.filter(([name]) =>
  name.startsWith("my-"),
)) {
  test(`${name}: showing a changed account clears old cards before runtime hydration finishes`, async (t) => {
    let principalId = "11111111-1111-4111-8111-111111111111";
    const app = {
      weconqAuth: { hasValidSession: () => true },
      getXiangwanAuthBinding: () => ({ principalId, generation: 1 }),
    };
    const previous = global.getApp;
    global.getApp = () => app;
    t.after(() => {
      if (previous) global.getApp = previous;
      else delete global.getApp;
    });
    const page = require(`./${name}/index`)[factory]({ [read]: async () => ({ items: [] }) });
    page.setData = (patch) => Object.assign(page.data, patch);
    page._active = true;
    await page[load](false);
    page.data.items = [{ title: "上个账号的数据" }];
    principalId = "22222222-2222-4222-8222-222222222222";
    let finish;
    app.runtimeReady = new Promise((resolve) => {
      finish = resolve;
    });
    page.onShow();
    assert.deepEqual(page.data.items, [], "must clear synchronously, not after hydration");
    page.onHide();
    finish();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(page.data.items, []);
  });
}

test("registered pages include the complete free-registration user chain", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "app.json"), "utf8"));
  [
    "pages/index/index",
    "pages/people/index",
    "pages/person-detail/index",
    "pages/past-activities/index",
    "pages/activity-review/index",
    "pages/session-collection/index",
    "pages/external-resource/index",
    "pages/session-detail/index",
    "pages/registration/index",
    "pages/contact-setup/index",
    "pages/policies/index",
    "pages/registration-confirm/index",
    "pages/registration-success/index",
    "pages/my/index",
    "pages/my-benefits/index",
    "pages/my-registrations/index",
    "pages/registration-detail/index",
    "pages/my-orders/index",
    "pages/order-detail/index",
    "pages/my-coupons/index",
    "pages/my-favorites/index",
    "pages/checkin-credential/index",
  ].forEach((page) => assert.ok(manifest.pages.includes(page)));
});

test("home exposes only detail navigation and exact Session detail has no selector", () => {
  const home = fs.readFileSync(path.join(ROOT, "pages", "index", "index.wxml"), "utf8");
  const detail = fs.readFileSync(path.join(ROOT, "pages", "session-detail", "index.wxml"), "utf8");
  assert.doesNotMatch(home, /立即报名/);
  assert.match(home, /openDetail/);
  assert.doesNotMatch(detail, /picker|选择场次|session-selector/i);
  assert.match(detail, /startRegistration/);
  assert.match(detail, /openLocation/);
  assert.match(detail, /detail\.historyText/);
  assert.match(detail, /wx:if="{{detail\.registrationReady}}"/);
  assert.match(detail, /wx:elif="{{detail\.paidRegistrationPending}}"/);
});

test("session detail body only renders explicit content, independently of its card cover", () => {
  const detail = fs.readFileSync(path.join(ROOT, "pages", "session-detail", "index.wxml"), "utf8");
  assert.doesNotMatch(detail, /src="\{\{detail\.coverImageUrl\}\}"/);
  assert.match(detail, /detail-content-flow/);
  assert.match(detail, /src="\{\{photo\.imageUrl\}\}"|src="\{\{block\.imageUrl\}\}"/);
});

test("home keeps social counts and renders trusted small avatar stacks", () => {
  const home = fs.readFileSync(path.join(ROOT, "pages", "index", "index.wxml"), "utf8");
  assert.match(home, /item\.participantCountText/);
  assert.match(home, /item\.wantText/);
  assert.match(home, /<t-avatar-group[^>]*t-class="avatar-stack"/s);
  assert.match(home, /<t-avatar\b[^>]*data-kind="participantAvatars"/s);
  assert.match(home, /<t-avatar\b[^>]*data-kind="favoriteAvatars"/s);
  assert.match(home, /binderror="onSocialAvatarError"/);
});

test("sitemap indexes only anonymous catalog pages", () => {
  const sitemap = JSON.parse(fs.readFileSync(path.join(ROOT, "sitemap.json"), "utf8"));
  assert.deepEqual(sitemap.rules, [
    { action: "allow", page: "pages/index/index" },
    { action: "allow", page: "pages/session-detail/index" },
    { action: "allow", page: "pages/past-activities/index" },
    { action: "allow", page: "pages/activity-review/index" },
    { action: "allow", page: "pages/people/index" },
    { action: "allow", page: "pages/person-detail/index" },
    { action: "disallow", page: "*" },
  ]);
});

test("global tabs keep the canonical home, past activities and my order", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "app.json"), "utf8"));
  assert.deepEqual(
    manifest.tabBar.list.map(({ pagePath, text }) => ({ pagePath, text })),
    [
      { pagePath: "pages/index/index", text: "首页" },
      { pagePath: "pages/past-activities/index", text: "往期活动" },
      { pagePath: "pages/my/index", text: "我的" },
    ],
  );
});

test("every page keeps its viewport gutter and TDesign classes cross component boundaries", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "app.json"), "utf8"));
  const styles = fs.readFileSync(path.join(ROOT, "app.wxss"), "utf8");
  const templates = manifest.pages
    .map((page) => fs.readFileSync(path.join(ROOT, `${page}.wxml`), "utf8"))
    .join("\n");

  assert.match(styles, /\.page\s*\{[^}]*padding-right:\s*28rpx;[^}]*padding-left:\s*28rpx;/s);
  assert.doesNotMatch(styles, /padding\s*:[^;]*env\(/);
  assert.doesNotMatch(templates, /<t-[^>]*\sclass="/s);
  assert.doesNotMatch(
    templates,
    /<(?:view|text|image|video|audio|block|scroll-view|canvas)[^>]*\st-class="/s,
  );
});

test("My hub uses one reservation list and exact order detail gates the payment action", () => {
  const hub = fs.readFileSync(path.join(ROOT, "pages", "my", "index.wxml"), "utf8");
  const hubSource = fs.readFileSync(path.join(ROOT, "pages", "my", "index.js"), "utf8");
  const reservations = fs.readFileSync(
    path.join(ROOT, "pages", "my-registrations", "index.wxml"),
    "utf8",
  );
  const legacy = fs.readFileSync(path.join(ROOT, "pages", "my-orders", "index.js"), "utf8");
  const detail = fs.readFileSync(path.join(ROOT, "pages", "order-detail", "index.wxml"), "utf8");
  assert.match(hubSource, /我的报名/);
  assert.doesNotMatch(hubSource, /title: "我的订单"/);
  assert.match(legacy, /redirectTo/);
  assert.doesNotMatch(legacy, /getMyOrders/);
  assert.match(reservations, /item\.paymentStatusText/);
  assert.match(reservations, /item\.refund\.successfulRefundText/);
  assert.match(detail, /detail\.order\.paymentStatusLabel/);
  assert.match(detail, /detail\.order\.refund\.successfulRefundText/);
  assert.match(detail, /<t-cell[\s\S]*title="成功退款"/);
  assert.match(detail, /<t-notice-bar[\s\S]*content="{{resultNavigationMessage}}"/);
  assert.doesNotMatch(reservations, /requestPayment/);
  assert.match(
    detail,
    /wx:if="{{detail\.order\.canPay && \(prepayRetryAvailable \|\| \(!detail\.order\.paymentConfirmationPending && !paymentNeedsQuery && detail\.order\.paymentStatus !== 'unknown'\)\)}}"/,
  );
  assert.match(detail, /id="order-query-payment"[\s\S]*?bindtap="verifyPayment"/);
  assert.match(detail, /bindtap="startPayment"/);
  assert.match(detail, /bindtap="verifyPayment"/);
});

test("My hub exposes coupons and favorites without inventing payment or coupon application", () => {
  const hubSource = fs.readFileSync(path.join(ROOT, "pages", "my", "index.js"), "utf8");
  const coupons = fs.readFileSync(path.join(ROOT, "pages", "my-coupons", "index.wxml"), "utf8");
  const favorites = fs.readFileSync(path.join(ROOT, "pages", "my-favorites", "index.wxml"), "utf8");
  const detail = fs.readFileSync(path.join(ROOT, "pages", "session-detail", "index.wxml"), "utf8");
  assert.match(hubSource, /我的优惠券/);
  assert.match(hubSource, /我的收藏/);
  assert.match(coupons, /item\.applicabilityText/);
  assert.match(favorites, /openSessions/);
  assert.match(detail, /favoriteSeries/);
  assert.doesNotMatch(coupons, /使用优惠券|立即支付|requestPayment/);
});

test("public People and owner Benefits are reachable without invented identity mutations", () => {
  const home = fs.readFileSync(path.join(ROOT, "pages", "index", "index.wxml"), "utf8");
  const people = fs.readFileSync(path.join(ROOT, "pages", "people", "index.js"), "utf8");
  const person = fs.readFileSync(path.join(ROOT, "pages", "person-detail", "index.js"), "utf8");
  const hubSource = fs.readFileSync(path.join(ROOT, "pages", "my", "index.js"), "utf8");
  const benefits = fs.readFileSync(path.join(ROOT, "pages", "my-benefits", "index.wxml"), "utf8");
  assert.match(home, /openPeople/);
  assert.match(people, /people_id=/);
  assert.match(person, /getPerson\(this\._peopleId\)/);
  assert.match(hubSource, /身份与贡献/);
  assert.match(benefits, /benefits\.currentRoles/);
  assert.match(benefits, /benefits\.hostContributionCount/);
  assert.doesNotMatch(benefits, /bindtap="(?:apply|edit)/i);
});

test("policy entries are accessible from the anonymous hub and link directly from protected routes", () => {
  const readPage = (page, extension = "wxml") =>
    fs.readFileSync(path.join(ROOT, "pages", page, "index." + extension), "utf8");
  assert.match(
    readPage("my"),
    /<\/block>\s+<t-cell\s+id="my-policies"[^>]+url="\/pages\/policies\/index"[^>]*\/>\s+<\/view>\s*$/,
  );
  for (const page of ["my-registrations", "registration-detail", "order-detail"]) {
    assert.match(
      readPage(page),
      /<t-cell[^>]+title="客服与联系方式"[^>]+url="\/pages\/policies\/index\?section=customer_service"/,
      page,
    );
  }
  for (const page of ["contact-setup", "my-profile", "registration"]) {
    assert.match(readPage(page, "js"), /\/pages\/policies\/index\?section=contact/, page);
  }
  assert.match(
    readPage("registration-confirm", "js"),
    /\/pages\/policies\/index\?section=cancellation/,
  );
  assert.match(readPage("registration-detail"), /\/pages\/policies\/index\?section=cancellation/);
  assert.match(readPage("policies"), /id="policy-{{item.section}}"/);
});

for (const [pageName, factory, requestMethod, options, response] of [
  ["people", "createPeoplePageDefinition", "getPeople", {}, { items: [] }],
  [
    "person-detail",
    "createPersonDetailPageDefinition",
    "getPerson",
    { people_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
    { person: { display_name: "社区人物" } },
  ],
  ["works", "createWorksPageDefinition", "getPublicWorkActivities", {}, { items: [], total: 0 }],
  [
    "work-detail",
    "createWorkDetailPageDefinition",
    "getPublicWork",
    { work_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
    { work: { title: "作品" }, documents: [] },
  ],
]) {
  test(`${pageName}: stale reads do not stop the current pull-down refresh`, async (t) => {
    const reads = [];
    let stopped = 0;
    global.wx = { stopPullDownRefresh: () => stopped++ };
    t.after(() => delete global.wx);
    const page = require(`./${pageName}/index`)[factory]({
      [requestMethod]: () => new Promise((resolve) => reads.push(resolve)),
    });
    page.setData = (patch) => Object.assign(page.data, patch);
    page.onLoad(options);
    page.onShow();
    const current = page.onPullDownRefresh();

    reads[0](response);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.data.loading, true);
    assert.equal(stopped, 0);

    reads[1](response);
    await current;
    assert.equal(page.data.loading, false);
    assert.equal(stopped, 1);
  });
}

test("past review routes preserve exact Instance and explicit next-Session choice", () => {
  const list = fs.readFileSync(path.join(ROOT, "pages", "past-activities", "index.js"), "utf8");
  const review = fs.readFileSync(
    path.join(ROOT, "features", "past-activities", "review-page.js"),
    "utf8",
  );
  const reviewTemplate = fs.readFileSync(
    path.join(ROOT, "pages", "activity-review", "index.wxml"),
    "utf8",
  );
  assert.match(list, /instance_id=/);
  assert.match(review, /session_selection_required/);
  assert.match(review, /pages\/session-collection\/index\?instance_id=/);
  assert.doesNotMatch(reviewTemplate, /查看各场次资料|openSessionResources/);
  assert.doesNotMatch(review, /review_instance_id|openSessionResources/);
  assert.match(review, /文件下载失败/);
  assert.match(reviewTemplate, /review\.contentBlocks/);
  assert.match(reviewTemplate, /活动详情/);
  assert.match(reviewTemplate, /!review\.documents\.length && !review\.contentBlocks\.length/);
  const sharedTemplate = fs.readFileSync(
    path.join(ROOT, "features", "past-activities", "review-documents.wxml"),
    "utf8",
  );
  assert.match(reviewTemplate, /template is="resource-documents"/);
  assert.match(sharedTemplate, /图片暂不可用，请重新加载回顾/);
  assert.doesNotMatch(review, /candidateSessionIds\[0\]/);
});

test("sensitive registration drafts have no persistent-storage callsite", () => {
  const sources = [
    path.join(ROOT, "app.js"),
    path.join(ROOT, "pages", "registration", "index.js"),
    path.join(ROOT, "pages", "registration-confirm", "index.js"),
  ].map((file) => fs.readFileSync(file, "utf8"));
  assert.doesNotMatch(sources.join("\n"), /(?:setStorage|setString|setJSON)\s*\(/);
});

test("check-in plaintext is neither persisted, logged nor bound into WXML", () => {
  const source = fs.readFileSync(
    path.join(ROOT, "features", "checkin-credential", "controller.js"),
    "utf8",
  );
  const model = fs.readFileSync(
    path.join(ROOT, "features", "checkin-credential", "model.js"),
    "utf8",
  );
  const template = fs.readFileSync(
    path.join(ROOT, "pages", "checkin-credential", "index.wxml"),
    "utf8",
  );
  assert.doesNotMatch(`${source}\n${model}`, /(?:setStorage|setString|setJSON|console\.)\s*\(/);
  assert.doesNotMatch(template, /qrToken|qr_token/);
});

test("final confirmation shows time and price with consent and a dedicated policies link", () => {
  const confirmation = fs.readFileSync(
    path.join(ROOT, "pages", "registration-confirm", "index.wxml"),
    "utf8",
  );
  assert.match(confirmation, /draft\.startAt.*draft\.endAt/);
  assert.match(confirmation, /quote\.payableText/);
  assert.match(confirmation, /活动须知/);
  assert.match(confirmation, /bindchange="updateNotice"/);
  assert.doesNotMatch(confirmation, /政策版本/);
  assert.match(confirmation, /openPoliciesPage/);
  assert.doesNotMatch(confirmation, /policy-content/);
  assert.match(confirmation, /editContact/);
  assert.match(confirmation, /editQuestionnaire/);
  assert.match(confirmation, /<t-cell[\s\S]*bind:click="editContact"/);
  assert.match(confirmation, /\{\{draft\.contactPhoneMasked\}\}/);
  assert.match(confirmation, /<t-avatar slot="image"/);
  assert.match(confirmation, /wx:if="{{draft.questionnaireConfigured}}"/);
  assert.doesNotMatch(confirmation, /sessionTitle|wx:key="fieldId"/);
});

test("registration form exposes policy content before contact inputs", () => {
  const form = fs.readFileSync(path.join(ROOT, "pages", "registration", "index.wxml"), "utf8");
  assert.match(form, /openPoliciesPage/);
  assert.doesNotMatch(form, /policy-content/);
  assert.ok(form.indexOf("openPoliciesPage") < form.indexOf('bindchange="updateContactName"'));
  assert.match(form, /昵称[\s\S]*class="required"[\s\S]*\*/);
  assert.match(form, /手机号[\s\S]*class="required"[\s\S]*\*/);
  assert.match(form, /手机号仅用于报名联系与活动通知，不会对外展示/);
  assert.match(form, /<t-result[\s\S]*报名资料已齐/);
  assert.match(form, /继续确认报名/);
  assert.match(form, /allow-uncheck="{{!item\.required}}"/);
  assert.match(form, /max="{{item\.max_selections}}"/);
  const policies = fs.readFileSync(path.join(ROOT, "pages", "policies", "index.wxml"), "utf8");
  assert.match(policies, /contactText/);
  assert.match(policies, /openPrivacyContract/);
});

test("policy and activity notice buttons cannot implicitly check consent", () => {
  const agreements = [
    ["contact-setup", "setup-agreement-policy", "updateAcknowledgement", "openPoliciesPage"],
    ["my-profile", "profile-agreement-policy", "updateContactAcknowledgement", "openPoliciesPage"],
    [
      "registration",
      "registration-agreement-policy",
      "updateContactAcknowledgement",
      "openPoliciesPage",
    ],
    ["registration-confirm", "booking-agreement-notice", "updateNotice", "toggleNotice"],
  ];
  for (const [page, id, change, action] of agreements) {
    const template = fs.readFileSync(path.join(ROOT, "pages", page, "index.wxml"), "utf8");
    const association = new RegExp(
      `<t-checkbox-group[^>]*bindchange="${change}"[^>]*>[\\s\\S]*?</t-checkbox-group>\\s*<t-button[^>]*id="${id}"[^>]*bindtap="${action}"`,
    );
    assert.match(
      template,
      association,
      `${page} renders a separate control after the checkbox group`,
    );
    assert.doesNotMatch(template, new RegExp(`catchtap="${action}"`));
  }
});

test("my registrations labels retained cards as stale when refresh fails", () => {
  const registrations = fs.readFileSync(
    path.join(ROOT, "pages", "my-registrations", "index.wxml"),
    "utf8",
  );
  assert.match(registrations, /errorMessage && items\.length/);
  assert.match(registrations, /上次成功加载/);
});

test("home labels retained cards as stale when a filter refresh fails", () => {
  const home = fs.readFileSync(path.join(ROOT, "pages", "index", "index.wxml"), "utf8");
  assert.match(home, /errorMessage && cards\.length/);
  assert.match(home, /上次成功加载/);
  assert.match(home, /可能不符合刚选择的筛选/);
});

test("registration list and detail render the authoritative street address", () => {
  const list = fs.readFileSync(path.join(ROOT, "pages", "my-registrations", "index.wxml"), "utf8");
  const detail = fs.readFileSync(
    path.join(ROOT, "pages", "registration-detail", "index.wxml"),
    "utf8",
  );
  assert.match(list, /item\.address/);
  assert.match(detail, /detail\.address/);
});

test("registration detail renders authoritative refund outcome and amounts", () => {
  const detail = fs.readFileSync(
    path.join(ROOT, "pages", "registration-detail", "index.wxml"),
    "utf8",
  );
  assert.match(detail, /detail\.refund\.statusLabel/);
  assert.match(detail, /detail\.refund\.requestedRefundText/);
  assert.match(detail, /detail\.refund\.successfulRefundText/);
  assert.match(detail, /detail\.refund\.resolvedAt/);
});

test("registration detail uses only its final server decision and persisted coupon fact", () => {
  const source = fs.readFileSync(
    path.join(ROOT, "pages", "registration-detail", "index.js"),
    "utf8",
  );
  const template = fs.readFileSync(
    path.join(ROOT, "pages", "registration-detail", "index.wxml"),
    "utf8",
  );
  assert.doesNotMatch(source, /applyCancellationPolicyCapability/);
  assert.match(template, /detail\.couponAdjustment/);
  assert.doesNotMatch(template, /cancellationResult\.couponAdjustment/);
});

test("registration detail restores the submitted contact with only a masked phone", () => {
  const detail = fs.readFileSync(
    path.join(ROOT, "pages", "registration-detail", "index.wxml"),
    "utf8",
  );
  assert.match(detail, /detail\.contactName/);
  assert.match(detail, /detail\.contactPhoneMasked/);
  assert.doesNotMatch(detail, /phoneE164|phone_e164/);
});

test("custom TDesign tabs track actual routes and recover a failed navigation", (t) => {
  const { TABS, createTabBarDefinition } = require("../custom-tab-bar/index");
  const { syncTabBar } = require("../utils/tab-bar");
  let pending;
  global.getCurrentPages = () => [{ route: TABS[1].value }];
  global.wx = {
    switchTab(options) {
      pending = options;
    },
    showToast() {},
  };
  t.after(() => {
    delete global.getCurrentPages;
    delete global.wx;
  });
  const def = createTabBarDefinition();
  const bar = {
    data: { ...def.data },
    ...def.methods,
    setData(changes) {
      this.data = { ...this.data, ...changes };
    },
  };
  bar.syncSelection();
  assert.equal(bar.data.value, TABS[1].value);
  bar.changeTab({ detail: { value: TABS[2].value } });
  assert.equal(bar.data.switching, true);
  assert.equal(bar.data.value, TABS[1].value);
  pending.fail();
  pending.complete();
  assert.equal(bar.data.switching, false);
  assert.equal(bar.data.value, TABS[1].value);
  bar.changeTab({ detail: { value: TABS[2].value } });
  pending.success();
  pending.complete();
  assert.equal(bar.data.value, TABS[2].value);
  syncTabBar({ getTabBar: () => bar }, TABS[0].value);
  assert.equal(bar.data.value, TABS[0].value);
  assert.ok(TABS.every((tab) => tab.icon));
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(ROOT, "app.json"), "utf8")).tabBar.custom,
    true,
  );
});

test("privacy-provider failure preserves readable contact and refund policies", async (t) => {
  const previousWx = global.wx;
  t.after(() => {
    global.wx = previousWx;
  });
  const { createPoliciesPageDefinition } = require("./policies/index");
  const page = createPoliciesPageDefinition();
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };
  page._active = true;
  page.data.loading = false;
  page.data.contactText = "联系人政策正文";
  page.data.cancellationText = "取消与退款正文";
  let fail;
  global.wx = {
    openPrivacyContract(options) {
      fail = options.fail;
    },
  };
  page.openPrivacyContract();
  fail();
  assert.equal(page.data.errorMessage, "");
  assert.ok(page.data.privacyError);
  assert.equal(page.data.contactText, "联系人政策正文");
  assert.equal(page.data.cancellationText, "取消与退款正文");
  page.openPrivacyContract();
  assert.equal(page.data.privacyError, "");
  page.onUnload();
  fail();
  assert.equal(page.data.privacyError, "");
});

test("policy return restores the source page and falls back only while active", (t) => {
  const previousWx = global.wx;
  t.after(() => {
    global.wx = previousWx;
  });
  const { createPoliciesPageDefinition } = require("./policies/index");
  const page = createPoliciesPageDefinition();
  page._active = true;
  const destinations = [];
  let back;
  global.wx = {
    navigateBack(options) {
      back = options;
    },
    switchTab(options) {
      destinations.push(options.url);
    },
  };
  page.goBack();
  assert.equal(back.delta, 1);
  assert.deepEqual(destinations, []);
  back.fail();
  assert.deepEqual(destinations, ["/pages/my/index"]);
  page.goBack();
  page.onUnload();
  back.fail();
  assert.deepEqual(destinations, ["/pages/my/index"]);
});

test("privacy open failures reveal normal-flow feedback and ignore superseded attempts", (t) => {
  const previousWx = global.wx;
  t.after(() => {
    global.wx = previousWx;
  });
  const { createPoliciesPageDefinition } = require("./policies/index");
  const page = createPoliciesPageDefinition();
  page._active = true;
  page.setData = (patch, done) => {
    Object.assign(page.data, patch);
    if (done) done();
  };
  const attempts = [],
    ticks = [],
    scrolls = [];
  global.wx = {
    openPrivacyContract(options) {
      attempts.push(options);
    },
    nextTick(callback) {
      ticks.push(callback);
    },
    pageScrollTo(options) {
      scrolls.push(options.selector);
    },
  };
  page.openPrivacyContract();
  attempts[0].fail();
  assert.ok(page.data.privacyError);
  page.openPrivacyContract();
  attempts[0].fail();
  assert.equal(page.data.privacyError, "");
  ticks.splice(0).forEach((tick) => tick());
  assert.deepEqual(scrolls, []);
  attempts[1].fail();
  ticks.splice(0).forEach((tick) => tick());
  assert.deepEqual(scrolls, ["#policy-privacy-error"]);
  page.openPrivacyContract();
  page.onUnload();
  attempts[2].fail();
  assert.equal(page.data.privacyError, "");
  assert.equal(ticks.length, 0);
});
