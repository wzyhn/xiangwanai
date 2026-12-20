"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHomePageDefinition, formatLocalDateLabel, todayInShanghai } = require("./index");
const { createXiangwanApi } = require("../../services/xiangwan-api");
const { setActivityTypeCatalogue } = require("../../utils/activity-types");

function attachPageRuntime(page) {
  page.data = { ...page.data, filter: { ...page.data.filter } };
  page.setData = (changes) => {
    Object.entries(changes).forEach(([key, value]) => {
      if (key.startsWith("filter.")) page.data.filter[key.slice(7)] = value;
      else page.data[key] = value;
    });
  };
}

test("stale image errors leave the current hero and cover in place", () => {
  const page = createHomePageDefinition();
  page.data.heroImageUrl = "https://api.example.com/current-hero.webp";
  page.data.cards = [
    { sessionId: "example", coverImageUrl: "https://api.example.com/current-cover.webp" },
  ];
  const patches = [];
  page.setData = (patch) => patches.push(patch);
  const event = (url) => ({ currentTarget: { dataset: { sessionId: "example", url } } });

  page.onHeroImageError(event("https://api.example.com/old-hero.webp"));
  page.onCoverImageError(event("https://api.example.com/old-cover.webp"));
  assert.deepEqual(patches, []);

  page.onHeroImageError(event(page.data.heroImageUrl));
  page.onCoverImageError(event(page.data.cards[0].coverImageUrl));
  assert.deepEqual(patches, [{ heroImageFailed: true }, { "cards[0].coverImageUrl": "" }]);
});

test("home return restores tab selection and dismisses transient filters without losing choices", () => {
  const page = createHomePageDefinition();
  attachPageRuntime(page);
  page.data.filter.area = "heping";
  const closed = [];
  page.selectComponent = (id) => ({ closeDropdown: () => closed.push(id) });
  page.data.calendarVisible = true;
  const changes = [];
  page.getTabBar = () => ({ setData: (value) => changes.push(value) });
  page.onHide();
  page.onShow();
  assert.deepEqual(closed, ["#activity-filter", "#area-filter", "#time-filter"]);
  assert.equal(page.data.calendarVisible, false);
  assert.equal(page.data.filter.area, "heping");
  assert.deepEqual(changes, [{ value: "pages/index/index", switching: false }]);
});

test("reset filters clears date and tags and requests the default feed once", async () => {
  const page = createHomePageDefinition();
  attachPageRuntime(page);
  Object.assign(page.data.filter, {
    area: "online",
    activityType: "course",
    timeWindow: "local_date",
    localDate: "2026-10-08",
    quickTags: ["ai"],
  });
  let calls = 0;
  page.loadHome = async (append) => {
    assert.equal(append, false);
    calls++;
  };
  await page.resetFilters();
  assert.deepEqual(page.data.filter, {
    activityType: "all",
    area: "all",
    timeWindow: "all",
    localDate: "",
    quickTags: [],
    limit: 20,
  });
  assert.equal(calls, 1);
});

test("home filters use the server type name and retain the stable code", async () => {
  const code = "000000000000000000000000000000ab";
  const page = createHomePageDefinition({
    getActivityTypes: async () => [{ code, name: "城市共学" }],
    getHomeSessions: async () => ({ cards: [] }),
  });
  attachPageRuntime(page);
  assert.deepEqual(page.data.activityFilters, [{ value: "all", label: "全部活动" }]);
  page._active = true;
  await page.loadHome(false);
  assert.deepEqual(page.data.activityFilters, [
    { value: "all", label: "全部活动" },
    { value: code, label: "城市共学" },
  ]);
  page.loadHome = () => {};
  page.selectActivity({ currentTarget: { dataset: { value: code } } });
  assert.equal(page.data.filter.activityType, code);
  assert.equal(page.data.activityFilterLabel, "城市共学");
});

test("catalogue deletion replaces the missing home category without losing other filters", async () => {
  const queries = [];
  const page = createHomePageDefinition({
    getActivityTypes: async () => [{ code: "course", name: "AI 实践课程" }],
    getHomeSessions: async (filter) => {
      queries.push(filter);
      return { cards: [] };
    },
  });
  attachPageRuntime(page);
  Object.assign(page.data.filter, {
    activityType: "000000000000000000000000000000ab",
    area: "online",
    timeWindow: "local_date",
    localDate: "2026-10-18",
    quickTags: ["ai"],
  });
  page._active = true;
  await page.loadHome(false);
  assert.equal(page.data.filter.activityType, "all");
  assert.equal(page.data.activityFilterLabel, "全部活动");
  assert.equal(queries.length, 2);
  assert.deepEqual(queries[1], { ...page.data.filter, cursor: "" });
  assert.equal(queries[0].area, "online");
  assert.equal(queries[0].localDate, "2026-10-18");
  assert.deepEqual(queries[0].quickTags, ["ai"]);
  assert.deepEqual(page.data.activityFilters, [
    { value: "all", label: "全部活动" },
    { value: "course", label: "AI 实践课程" },
  ]);
});

test("a failed initial catalogue read preserves the usable home feed without fixed categories", async () => {
  let feedReads = 0;
  const page = createHomePageDefinition({
    getActivityTypes: async () => {
      throw new Error("目录读取失败");
    },
    getHomeSessions: async () => {
      feedReads++;
      return { cards: [] };
    },
  });
  attachPageRuntime(page);
  page._active = true;
  await page.loadHome(false);
  assert.deepEqual(page.data.activityFilters, [{ value: "all", label: "全部活动" }]);
  assert.equal(feedReads, 1);
  assert.equal(page.data.errorMessage, "");
  assert.ok(page.data.activityTypesError);
  assert.equal(page.data.loading, false);
});

test("Shanghai date helpers keep the exact local-date filter label", () => {
  assert.equal(todayInShanghai(new Date("2026-09-15T16:30:00.000Z")), "2026-09-16");
  assert.equal(formatLocalDateLabel("2026-09-20"), "9月20日");
  assert.equal(formatLocalDateLabel("invalid"), "指定日期");
});

test("a selected local date can reopen the TDesign calendar without changing the applied filter", () => {
  const page = createHomePageDefinition();
  attachPageRuntime(page);
  page.loadHome = () => {};
  page.selectLocalDate({ detail: { value: "2026-10-18" } });
  page.openDatePicker();
  assert.equal(page.data.calendarVisible, true);
  page.closeDatePicker();
  assert.equal(page.data.filter.localDate, "2026-10-18");
  assert.equal(page.data.filter.timeWindow, "local_date");
});

test("home sends an explicit local date and clears it when switching time windows", () => {
  const filters = [];
  const page = createHomePageDefinition({
    async getHomeSessions(filter) {
      filters.push(filter);
      return { cards: [] };
    },
  });
  attachPageRuntime(page);
  page._active = true;
  page.loadHome = (append) => {
    filters.push({ ...page.data.filter, append });
  };

  page.selectLocalDate({ detail: { value: "2026-09-20" } });
  assert.equal(page.data.filter.timeWindow, "local_date");
  assert.equal(page.data.filter.localDate, "2026-09-20");
  assert.equal(page.data.timeFilterLabel, "9月20日");
  assert.equal(page.data.timeFilters.at(-1).label, "9月20日");
  assert.equal(filters[0].localDate, "2026-09-20");

  page.selectTime({ currentTarget: { dataset: { value: "this_week" } } });
  assert.equal(page.data.filter.timeWindow, "this_week");
  assert.equal(page.data.filter.localDate, "");
  assert.equal(page.data.timeFilterLabel, "本周");
});

test("home quick-tag reset returns to the unfiltered feed", () => {
  const page = createHomePageDefinition();
  attachPageRuntime(page);
  page.data.filter.quickTags = ["roundtable"];
  page.loadHome = () => {};

  page.clearQuickTags();

  assert.deepEqual(page.data.filter.quickTags, []);
});

test("quick tags reflect the user's selection before a slow or failed request returns", () => {
  const page = createHomePageDefinition();
  attachPageRuntime(page);
  page.data.quickTags = [{ code: "ai", label: "AI 实践", selected: false }];
  page.loadHome = () => {};
  page.toggleQuickTag({ currentTarget: { dataset: { code: "ai" } } });
  assert.equal(page.data.quickTags[0].selected, true);
  page.clearQuickTags();
  assert.equal(page.data.quickTags[0].selected, false);
});

test("home filter triggers distinguish activity and area and retain selected values", () => {
  const page = createHomePageDefinition();
  assert.equal(page.data.activityFilters[0].label, "全部活动");
  assert.equal(page.data.areaFilters[0].label, "全部区域");
  const template = fs.readFileSync(path.join(__dirname, "index.wxml"), "utf8");
  for (const value of ["activityFilterLabel", "areaFilterLabel", "timeFilterLabel"])
    assert.match(template, new RegExp('label="\\{\\{[^"\\n]*' + value + '[^"\\n]*\\}\\}"'));
  assert.ok(template.includes("'全部活动'"));
  assert.ok(template.includes("'全部区域'"));
  assert.doesNotMatch(template, /filter-trigger-label/);
  assert.match(template, /aria-label="筛选区域：/);
});

for (const [route, createPage, listMethod, response] of [
  ["home", createHomePageDefinition, "getHomeSessions", { cards: [] }],
  [
    "past",
    require("../past-activities/index").createPastActivitiesPageDefinition,
    "getPastActivities",
    { items: [] },
  ],
]) {
  test(`${route} keeps its feed and current filters when catalogue lookup fails`, async () => {
    let reads = 0;
    const page = createPage({
      getActivityTypes: async () => {
        throw new Error("目录暂不可用");
      },
      [listMethod]: async (filter) => {
        reads++;
        assert.equal(filter.activityType, "course");
        return response;
      },
    });
    attachPageRuntime(page);
    page._active = true;
    page.data.filter.activityType = "course";
    page.data.activityFilters = [
      { value: "all", label: "全部" },
      { value: "course", label: "已有目录名称" },
    ];
    await (route === "home" ? page.loadHome(false) : page.loadPastActivities(false));
    assert.equal(reads, 1);
    assert.equal(page.data.errorMessage, "");
    assert.ok(page.data.activityTypesError);
    assert.equal(page.data.filter.activityType, "course");
    assert.equal(page.data.activityFilters[1].label, "已有目录名称");
  });
  test(`${route} catalogue retry can update labels during pagination without resetting the feed cursor`, async () => {
    const code = "000000000000000000000000000000ab";
    const page = createPage({ getActivityTypes: async () => [{ code, name: "城市共学" }] });
    attachPageRuntime(page);
    page._active = true;
    page.data.loading = false;
    page.data.loadingMore = true;
    page.data.nextCursor = "retained-cursor";
    const property = route === "home" ? "cards" : "items";
    page.data[property] = [
      {
        instanceId: "same-instance",
        seriesId: "same-series",
        activityTypeCode: code,
        activityType: "活动",
      },
    ];
    await page.refreshActivityTypes();
    assert.equal(page.data[property][0].activityType, "城市共学");
    assert.equal(page.data[property][0].instanceId, "same-instance");
    assert.equal(page.data.nextCursor, "retained-cursor");
  });
  test(`${route} refreshes the feed and custom categories while preserving filters when the retained tab returns`, async () => {
    const catalogue = [
      { code: "000000000000000000000000000000ab", name: "城市共学" },
      { code: "000000000000000000000000000000ac", name: "周末运动" },
    ];
    let reads = 0,
      queries = 0;
    const page = createPage({
      getActivityTypes: async (refresh) => {
        assert.equal(refresh, true);
        reads++;
        return catalogue;
      },
      [listMethod]: async () => {
        queries++;
        return response;
      },
    });
    attachPageRuntime(page);
    page._active = true;
    page.data.loading = false;
    page.data.filter.activityType = catalogue[0].code;
    page.data.activityFilters = [
      { value: "all", label: "全部" },
      { value: catalogue[0].code, label: "旧名称" },
    ];
    page.onHide();
    page.onShow();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads, 1);
    assert.equal(queries, 1, "a returning tab must pick up published or withdrawn activities");
    assert.deepEqual(
      page.data.activityFilters.slice(1),
      catalogue.map((x) => ({ value: x.code, label: x.name })),
    );
    assert.equal(page.data.filter.activityType, catalogue[0].code);
    assert.equal(page.data.activityTypesLoading, false);
  });
  test(`${route} revalidates the loaded window on return and safely retries a partial failure`, async () => {
    const collection = route === "home" ? "cards" : "items";
    const idKey = route === "home" ? "session_id" : "instance_id";
    const property = route === "home" ? "sessionId" : "instanceId";
    const row = (id) => ({ [idKey]: id, instance_title: id, series_id: "series" });
    const original = Array.from({ length: 65 }, (_, index) => row(`activity-${index + 1}`));
    const updated = [row("newly-published"), ...original.slice(1)];
    const queries = [];
    let records = original;
    let fail = false;
    const page = createPage({
      [listMethod]: async (filter) => {
        queries.push({ ...filter });
        const expectedPrefix = records === original ? "original-" : "current-";
        if (filter.cursor) assert.ok(filter.cursor.startsWith(expectedPrefix));
        const offset = Number(filter.cursor.slice(expectedPrefix.length)) || 0;
        if (fail && offset === 50) throw new Error("second page unavailable");
        const end = offset + filter.limit;
        return {
          [collection]: records.slice(offset, end),
          next_cursor: end < records.length ? `${expectedPrefix}${end}` : "",
        };
      },
    });
    attachPageRuntime(page);
    page._active = true;
    const load = (append) =>
      route === "home" ? page.loadHome(append) : page.loadPastActivities(append);
    await load(false);
    await load(true);
    await load(true);
    assert.equal(page.data[collection].length, 60);
    records = updated;
    fail = true;
    page.onHide();
    page.onShow();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(
      queries.slice(3).map(({ cursor, limit }) => [cursor, limit]),
      [
        ["", 50],
        ["current-50", 10],
      ],
    );
    assert.ok(page.data.errorMessage);
    assert.equal(page.data[collection][0][property], "activity-1");
    assert.equal(page.data.nextCursor, "original-60");
    await load(true);
    assert.equal(queries.length, 5, "a failed refresh must fence the old cursor");

    fail = false;
    page.retry();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.data.errorMessage, "");
    assert.equal(page.data[collection].length, 60);
    assert.equal(page.data[collection][0][property], "newly-published");
    assert.equal(
      page.data[collection].some((item) => item[property] === "activity-1"),
      false,
    );
    assert.equal(page.data.nextCursor, "current-60");
    await load(true);
    assert.equal(page.data[collection].length, 65);

    page.selectActivity({ currentTarget: { dataset: { value: "course" } } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(queries.at(-1).limit, 20);
    assert.equal(queries.at(-1).cursor, "");
    assert.equal(queries.at(-1).activityType, "course");
    assert.equal(page.data[collection].length, 20);
  });
  test(`${route} category refresh preserves usable old data on failure and recovers on retry`, async () => {
    let fail = true;
    const page = createPage({
      getActivityTypes: async () => {
        if (fail) throw new Error("目录不可用");
        return [{ code: "course", name: "AI 创作课" }];
      },
      [listMethod]: async () => response,
    });
    attachPageRuntime(page);
    page._active = true;
    page.data.loading = false;
    const before = page.data.activityFilters;
    await page.refreshActivityTypes();
    assert.equal(page.data.activityFilters, before);
    assert.ok(page.data.activityTypesError);
    fail = false;
    await page.refreshActivityTypes();
    assert.equal(page.data.activityTypesError, "");
    assert.equal(page.data.activityFilters[1].label, "AI 创作课");
  });
  test(`${route} ignores an old category response after navigation or a newer feed query`, async () => {
    let finish;
    const page = createPage({
      getActivityTypes: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      [listMethod]: async () => response,
    });
    attachPageRuntime(page);
    page._active = true;
    page.data.loading = false;
    const before = page.data.activityFilters;
    const pending = page.refreshActivityTypes();
    page.onHide();
    finish([{ code: "course", name: "迟到分类" }]);
    await pending;
    assert.equal(page.data.activityFilters, before);
    assert.equal(page.data.activityTypesLoading, false);
    page._active = true;
    const newer = page.refreshActivityTypes();
    const finishOld = finish;
    await (route === "home" ? page.loadHome(false) : page.loadPastActivities(false));
    finishOld([{ code: "course", name: "过时分类" }]);
    await newer;
    assert.equal(page.data.activityFilters, before);
    finish([{ code: "course", name: "最新分类" }]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.data.activityFilters[1].label, "最新分类");
  });
  for (const fail of [false, true]) {
    test(`${route} renders and paginates while its catalogue is pending (${fail ? "failure" : "success"})`, async () => {
      const code = "000000000000000000000000000000ab";
      let resolveTypes, rejectTypes;
      let reads = 0;
      const page = createPage({
        getActivityTypes: () =>
          new Promise((resolve, reject) => {
            resolveTypes = resolve;
            rejectTypes = reject;
          }),
        [listMethod]: async (_filter, options) => {
          assert.equal(options.hydrateTypes, false);
          reads++;
          return route === "home"
            ? {
                cards: [{ session_id: `session-${reads}`, activity_type: code }],
                next_cursor: `cursor-${reads}`,
              }
            : {
                items: [
                  { instance_id: `instance-${reads}`, series_id: "series", activity_type: code },
                ],
                next_cursor: `cursor-${reads}`,
              };
        },
      });
      attachPageRuntime(page);
      page._active = true;
      const load = route === "home" ? "loadHome" : "loadPastActivities";
      const property = route === "home" ? "cards" : "items";
      // The primary request must finish without resolving or rejecting the
      // metadata promise. This also exercises the service hydration bypass.
      await page[load](false);
      assert.equal(page.data.loading, false);
      assert.equal(page.data.activityTypesLoading, true);
      assert.equal(page.data[property].length, 1);
      await page[load](true);
      assert.equal(page.data[property].length, 2);
      if (fail) rejectTypes(new Error("分类暂不可用"));
      else resolveTypes([{ code, name: "城市共学" }]);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(page.data.nextCursor, "cursor-2");
      assert.equal(page.data.activityTypesLoading, false);
      assert.equal(page.data.errorMessage, "");
      if (fail) assert.ok(page.data.activityTypesError);
      else assert.ok(page.data[property].every((item) => item.activityType === "城市共学"));
    });
  }
  test(`${route} fetches current category names on return while an older catalogue request is pending`, async (t) => {
    t.after(() => setActivityTypeCatalogue([]));
    const oldType = { code: "custom", name: "自定义活动" };
    const namedTypes = [
      { code: "000000000000000000000000000000ab", name: "城市共学" },
      { code: "000000000000000000000000000000ac", name: "周末运动" },
    ];
    const pending = [];
    const feeds = [];
    const api = createXiangwanApi({
      request({ url, authMode }) {
        assert.equal(authMode, "none");
        const requests = url.endsWith("/activity-types") ? pending : feeds;
        return new Promise((resolve) => requests.push(resolve));
      },
    });
    const page = createPage(api);
    attachPageRuntime(page);
    page._active = true;
    page.data.filter.activityType = namedTypes[0].code;
    const load = route === "home" ? page.loadHome(false) : page.loadPastActivities(false);
    page.onHide();
    page.onShow();
    assert.equal(pending.length, 1);
    pending[0]({ items: [oldType] });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(pending.length, 2);
    assert.equal(page.data.filter.activityType, namedTypes[0].code);
    const feed =
      route === "home"
        ? {
            ...response,
            community_name: "",
            brand_intro: "",
            hero_mode: "text",
            hero_eyebrow: "",
            hero_subtitle: "",
            hero_image_url: "",
            hero_image_alt: "",
            brand_status: "active",
            brand_publication_version: 1,
            brand_published_at: "2026-10-01T00:00:00Z",
            available_quick_tags: [],
          }
        : { ...response, active_activity_type: namedTypes[0].code };
    feeds.forEach((resolve) => resolve(feed));
    await load;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.data.loading, false);
    assert.equal(page.data.errorMessage, "");
    assert.equal(page.data.activityTypesLoading, true);
    pending[1]({ items: [oldType, ...namedTypes] });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(
      page.data.activityFilters.slice(1),
      [oldType, ...namedTypes].map(({ code, name }) => ({ value: code, label: name })),
    );
    assert.equal(page.data.filter.activityType, namedTypes[0].code);
    assert.equal(page.data.activityTypesLoading, false);
  });
  test(`${route} drops a removed type while preserving other filters`, async () => {
    const queries = [];
    const page = createPage({
      getActivityTypes: async () => [{ code: "course", name: "课程" }],
      [listMethod]: async (filter) => {
        queries.push(filter);
        return response;
      },
    });
    attachPageRuntime(page);
    page._active = true;
    page.data.loading = false;
    page.data.filter.activityType = "000000000000000000000000000000ab";
    page.data.filter.area = "online";
    await page.refreshActivityTypes();
    assert.equal(page.data.filter.activityType, "all");
    assert.equal(page.data.filter.area, "online");
    assert.equal(queries.length, 1);
    assert.equal(queries[0].activityType, "all");
    assert.equal(queries[0].area, "online");
  });
  test(`${route} an older response cannot dismiss the current pull-down refresh`, async (t) => {
    let stopped = 0;
    global.wx = { stopPullDownRefresh: () => stopped++ };
    t.after(() => delete global.wx);
    const pending = [];
    const page = createPage({
      [listMethod]: () => new Promise((resolve) => pending.push(resolve)),
    });
    attachPageRuntime(page);
    page._active = true;
    const load = route === "home" ? "loadHome" : "loadPastActivities";
    const first = page[load](false);
    const second = page[load](false);
    pending[0](response);
    await first;
    assert.equal(stopped, 0);
    assert.equal(page.data.loading, true);
    pending[1](response);
    await second;
    assert.equal(stopped, 1);
    assert.equal(page.data.loading, false);
  });
}
