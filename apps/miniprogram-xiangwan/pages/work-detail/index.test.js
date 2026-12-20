"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createWorkDetailPageDefinition } = require("./index");
const ID = "11111111-1111-4111-8111-111111111111";
const TARGET = "22aa2222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const flush = () => new Promise((resolve) => setImmediate(resolve));
test("work detail revalidates withdrawals after returning and never crops into a review grid", async () => {
  let published = true,
    reads = 0;
  const page = createWorkDetailPageDefinition({
    async getPublicWork(id) {
      assert.equal(id, ID);
      reads++;
      if (!published) throw new Error("作品已下架");
      return { work: { id: ID, instance_id: TARGET, title: "共创作品" }, documents: [] };
    },
  });
  page.setData = (patch) => Object.assign(page.data, patch);
  page.onLoad({ work_id: ID });
  page.onShow();
  await flush();
  assert.equal(reads, 1);
  assert.equal(page.data.work.title, "共创作品");
  page.onHide();
  published = false;
  page.onShow();
  await flush();
  assert.equal(page.data.work, null);
  assert.equal(page.data.review, null);
  assert.match(page.data.errorMessage, /下架/);
  assert.equal(page.onShareAppMessage().path, `/pages/work-detail/index?work_id=${ID}`);
});

test("work gallery preserves signed image URLs and only accepts callbacks for its current publication", async (t) => {
  const original = "https://example.com/work.png?signature=old%2B%2F&expires=1";
  const replacement = "https://example.com/work.png?signature=new%2F%2B&expires=2";
  const retained = "https://example.com/tall.png?signature=same%2B%2F&expires=3";
  let signedUrl = original;
  let reads = 0;
  const previews = [];
  global.wx = { previewImage: (options) => previews.push(options) };
  t.after(() => delete global.wx);
  const page = createWorkDetailPageDefinition({
    async getPublicWork(id) {
      assert.equal(id, ID);
      reads++;
      return {
        work: { id, instance_id: TARGET, title: "共创作品" },
        documents: [
          {
            relation_id: TARGET,
            title: "作品图片",
            blocks: [signedUrl, retained].map((url, index) => ({
              block_id: index === 0 ? ID : OTHER,
              type: "image",
              availability: "available",
              external_url: url,
            })),
          },
        ],
      };
    },
  });
  page.setData = (patch) => Object.assign(page.data, patch);
  const event = (revision, url) => ({
    currentTarget: { dataset: { revision, url } },
    target: { dataset: {} },
  });
  page.onLoad({ work_id: ID });
  page.onShow();
  await flush();
  const firstRevision = page.data.reviewRenderVersion;
  assert.ok(firstRevision > 0);
  assert.equal(page.data.review.documents[0].kind, "work");
  page.handleMediaError(event(firstRevision, original));
  page.previewReviewImage(event(firstRevision, retained));
  assert.deepEqual(previews[0].urls, [retained]);
  page.retryMedia(event(firstRevision, original));
  page.previewReviewImage(event(firstRevision, original));
  assert.equal(previews[1].current, original);
  assert.deepEqual(previews[1].urls, [original, retained]);
  assert.equal(reads, 1);

  signedUrl = replacement;
  await page.onPullDownRefresh();
  assert.equal(reads, 2);
  const currentRevision = page.data.reviewRenderVersion;
  assert.ok(currentRevision > firstRevision);
  page.handleMediaError(event(firstRevision, retained));
  page.previewReviewImage(event(firstRevision, retained));
  page.previewReviewImage(event(currentRevision, original));
  previews[1].fail();
  assert.deepEqual(page.data.failedImages, {});
  assert.equal(page.data.resourceErrorMessage, "");
  assert.equal(previews.length, 2);

  page.handleMediaError(event(currentRevision, retained));
  page.retryMedia(event(firstRevision, retained));
  assert.deepEqual(page.data.failedImages, { [retained]: true });
  page.retryMedia(event(currentRevision, retained));
  page.previewReviewImage(event(currentRevision, replacement));
  assert.equal(previews[2].current, replacement);
  assert.deepEqual(previews[2].urls, [replacement, retained]);
});

test("work detail does not register the review Page as a module side effect", () => {
  const source = require("node:fs").readFileSync(
    require("node:path").resolve(__dirname, "../../features/past-activities/review-page.js"),
    "utf8",
  );
  assert.doesNotMatch(source, /\bPage\s*\(/);
});

test("work detail reuses the exact period list and redirects other entries to the published period", async (t) => {
  const page = createWorkDetailPageDefinition({
    getPublicWork: async (id) => ({
      work: { id, instance_id: TARGET.toUpperCase() },
      documents: [],
    }),
  });
  page.setData = (patch) => Object.assign(page.data, patch);
  page.onLoad({ work_id: ID, instance_id: OTHER });
  await flush();
  const route = "pages/works/index";
  const detail = { route: "pages/work-detail/index" };
  const destination = ["redirect", `/${route}?instance_id=${TARGET}`];
  const actions = [];
  const group = { route, _instanceId: "" };
  const matching = { route, _instanceId: TARGET };
  let stack = [group, matching, detail];
  let backFails = false;
  global.getCurrentPages = () => stack;
  global.wx = {
    navigateBack({ delta, fail }) {
      actions.push(["back", delta]);
      if (backFails) fail?.();
    },
    redirectTo: ({ url }) => actions.push(["redirect", url]),
  };
  t.after(() => {
    delete global.getCurrentPages;
    delete global.wx;
  });

  page.browseWorks();
  stack = [group, { route, _instanceId: OTHER }, detail];
  page.browseWorks();
  stack = [detail];
  page.browseWorks();
  stack = [group, matching, detail];
  backFails = true;
  page.browseWorks();
  assert.deepEqual(actions, [["back", 1], destination, destination, ["back", 1], destination]);
});
