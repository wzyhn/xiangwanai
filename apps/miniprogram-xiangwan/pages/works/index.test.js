"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createWorksPageDefinition } = require("./index");
const flush = () => new Promise((resolve) => setImmediate(resolve));
const INSTANCE_ID = "22222222-2222-4222-8222-222222222222";
test("work catalogue paginates by activities and ignores hidden requests", async () => {
  const pending = [];
  const page = createWorksPageDefinition({
    getPublicWorkActivities: (page) => new Promise((resolve) => pending.push({ page, resolve })),
  });
  page.setData = (patch) => Object.assign(page.data, patch);
  page.onLoad();
  page.onShow();
  assert.equal(pending.length, 1);
  page.onHide();
  page.onShow();
  assert.equal(pending.length, 2);
  pending[0].resolve({ items: [{ instance_id: "old", title: "stale" }], total: 1 });
  await flush();
  assert.equal(page.data.items.length, 0);
  pending[1].resolve({ items: [{ instance_id: "new", title: "fresh" }], total: 25 });
  await flush();
  assert.equal(page.data.items[0].title, "fresh");
  assert.equal(page.data.hasMore, true);
  const more = page.load(true);
  assert.equal(pending[2].page, 2);
  pending[2].resolve({
    items: [
      { instance_id: "new", title: "updated" },
      { instance_id: "other", title: "second" },
    ],
    total: 25,
  });
  await more;
  assert.equal(page.data.items.length, 2);
  assert.equal(page.data.items[0].title, "updated");
  assert.equal(page.data.hasMore, false);
});

test("an invalid collection link only opens the catalogue on explicit navigation", async (t) => {
  let reads = 0;
  const routes = [];
  global.wx = { redirectTo: ({ url }) => routes.push(url) };
  t.after(() => delete global.wx);
  for (const instance_id of ["invalid", ""]) {
    const previousRedirects = routes.length;
    const page = createWorksPageDefinition({
      async getPublicWorkActivities() {
        reads++;
        return { items: [], total: 0 };
      },
    });
    page.setData = (patch) => Object.assign(page.data, patch);
    page.onLoad({ instance_id });
    page.onShow();
    await page.onPullDownRefresh();
    assert.equal(page.data.invalidRoute, true);
    assert.match(page.data.errorMessage, /链接已失效/);
    assert.equal(routes.length, previousRedirects);
    page.retry();
  }
  assert.deepEqual(routes, ["/pages/works/index", "/pages/works/index"]);
  assert.equal(reads, 0);
});

test("a delayed old cover failure cannot hide the current published cover", async (t) => {
  global.getApp = () => ({ globalData: { apiBaseUrl: "https://api.example.test" } });
  t.after(() => delete global.getApp);
  let cover = "/api/v1/xiangwan/covers/old.jpg";
  const page = createWorksPageDefinition({
    async getPublicWorkActivities() {
      return { items: [{ instance_id: INSTANCE_ID, cover_image_url: cover }], total: 1 };
    },
  });
  page.setData = (patch) => Object.assign(page.data, patch);
  page.onLoad();
  page.onShow();
  await flush();
  const oldCover = page.data.items[0].cover;
  const failCover = (url) =>
    page.imageError({ currentTarget: { dataset: { id: INSTANCE_ID, url } } });
  failCover(oldCover);
  assert.equal(page.data.failedImages[INSTANCE_ID], oldCover);

  cover = "/api/v1/xiangwan/covers/new.jpg";
  await page.onPullDownRefresh();
  const newCover = page.data.items[0].cover;
  assert.match(newCover, /new\.jpg$/);
  failCover(oldCover);
  assert.equal(page.data.failedImages[INSTANCE_ID], undefined);
  failCover(newCover);
  assert.equal(page.data.failedImages[INSTANCE_ID], newCover);
});
