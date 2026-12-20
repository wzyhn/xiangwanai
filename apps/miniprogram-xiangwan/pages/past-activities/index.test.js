"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPastActivitiesPageDefinition, mergePastActivities } = require("./index");

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function attachPageRuntime(page) {
  page.data = { ...page.data, filter: { ...page.data.filter } };
  page.setData = (changes) => {
    Object.entries(changes).forEach(([key, value]) => {
      if (key === "filter.activityType") page.data.filter.activityType = value;
      else page.data[key] = value;
    });
  };
}

test("only the current past activity cover can be cleared on error", () => {
  const page = createPastActivitiesPageDefinition();
  attachPageRuntime(page);
  page.data.items = [
    { instanceId: "past-instance", coverImageUrl: "https://example.com/current.webp" },
  ];
  const error = (url) =>
    page.onPastCoverImageError({
      currentTarget: { dataset: { instanceId: "past-instance", url } },
    });
  error("https://example.com/old.webp");
  assert.equal(page.data.items[0].coverImageUrl, "https://example.com/current.webp");
  error(page.data.items[0].coverImageUrl);
  assert.equal(page.data.items[0].coverImageUrl, "");
});

test("past activity filters show only the server catalogue in its exact order", async () => {
  const code = "000000000000000000000000000000ab";
  const page = createPastActivitiesPageDefinition({
    getActivityTypes: async () => [
      { code, name: "城市共学" },
      { code: "special_event", name: "特别活动 · AI 交流" },
    ],
    getPastActivities: async () => ({ items: [] }),
  });
  attachPageRuntime(page);
  assert.deepEqual(page.data.activityFilters, [{ value: "all", label: "全部" }]);
  assert.equal(page.data.activityTabKey, "all");
  page._active = true;
  await page.loadPastActivities(false);
  assert.deepEqual(page.data.activityFilters, [
    { value: "all", label: "全部" },
    { value: code, label: "城市共学" },
    { value: "special_event", label: "特别活动 · AI 交流" },
  ]);
  assert.equal(page.data.activityTabKey, `all,${code},special_event`);
});

test("past activities reload by category and navigate with exact Instance", async (t) => {
  const calls = [];
  const navigations = [];
  global.wx = {
    navigateTo: ({ url }) => navigations.push(url),
    stopPullDownRefresh() {},
  };
  t.after(() => delete global.wx);
  const page = createPastActivitiesPageDefinition({
    async getPastActivities(filter) {
      calls.push(filter);
      return {
        items: [
          {
            instance_id: "instance-1",
            instance_title: "第一期",
            activity_type: "course",
            instance_status: "completed",
          },
        ],
      };
    },
  });
  attachPageRuntime(page);
  page.onLoad();
  await flush();
  page.selectActivity({ currentTarget: { dataset: { value: "course" } } });
  await flush();
  page.openReview({ currentTarget: { dataset: { instanceId: "instance-1" } } });

  assert.equal(calls.length, 2);
  assert.equal(calls[1].activityType, "course");
  assert.equal(navigations[0], "/pages/activity-review/index?instance_id=instance-1");
});

test("past activity pagination de-duplicates Instance cards", () => {
  assert.deepEqual(
    mergePastActivities(
      [{ instanceId: "one" }, { instanceId: "two" }],
      [{ instanceId: "two" }, { instanceId: "three" }],
    ).map((item) => item.instanceId),
    ["one", "two", "three"],
  );
});

test("switching category invalidates a slower request from the previous category", async () => {
  const code = "000000000000000000000000000000ab";
  const pending = new Map();
  const page = createPastActivitiesPageDefinition({
    getActivityTypes: async () => [{ code, name: "城市共学" }],
    getPastActivities({ activityType }) {
      return new Promise((resolve) => {
        pending.set(activityType, resolve);
      });
    },
  });
  attachPageRuntime(page);
  page.onLoad();
  await flush();
  page.selectActivity({ detail: { value: code } });
  await flush();
  pending.get(code)({
    items: [
      { instance_id: "current-instance", instance_title: "当前分类结果", activity_type: code },
    ],
  });
  await flush();
  pending.get("all")({
    items: [
      {
        instance_id: "stale-instance",
        instance_title: "旧分类结果",
        instance_status: "completed",
      },
    ],
  });
  await flush();
  await flush();

  assert.deepEqual(
    page.data.items.map((item) => item.instanceId),
    ["current-instance"],
  );
  assert.equal(page.data.filter.activityType, code);
});

test("catalogue deletion resets the selected category and stops the refresh spinner", async (t) => {
  let stopped = 0;
  global.wx = {
    stopPullDownRefresh() {
      stopped++;
    },
  };
  t.after(() => delete global.wx);
  const queries = [];
  const page = createPastActivitiesPageDefinition({
    getActivityTypes: async () => [],
    async getPastActivities(filter) {
      queries.push(filter);
      return { items: [] };
    },
  });
  attachPageRuntime(page);
  page._active = true;
  page.data.filter = { activityType: "000000000000000000000000000000ab", limit: 20 };
  page.data.loadMoreError = "上一分类加载失败";
  await page.onPullDownRefresh();
  assert.equal(stopped, 1);
  assert.equal(page.data.loadMoreError, "");
  assert.equal(page.data.loading, false);
  assert.equal(page.data.loadingMore, false);
  assert.equal(page.data.filter.activityType, "all");
  assert.equal(queries.length, 2);
  assert.equal(queries[1].activityType, "all");
  assert.deepEqual(page.data.activityFilters, [{ value: "all", label: "全部" }]);
});

test("a failed initial catalogue read leaves the independently validated past feed usable", async () => {
  let reads = 0;
  const page = createPastActivitiesPageDefinition({
    getActivityTypes: async () => {
      throw new Error("目录读取失败");
    },
    getPastActivities: async () => {
      reads++;
      return { items: [] };
    },
  });
  attachPageRuntime(page);
  page._active = true;
  await page.loadPastActivities(false);
  assert.deepEqual(page.data.activityFilters, [{ value: "all", label: "全部" }]);
  assert.equal(reads, 1);
  assert.equal(page.data.errorMessage, "");
  assert.ok(page.data.activityTypesError);
  assert.equal(page.data.loading, false);
});
