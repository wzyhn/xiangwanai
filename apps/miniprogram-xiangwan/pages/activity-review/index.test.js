"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createActivityReviewPageDefinition } = require("./index");
const { createXiangwanApi } = require("../../services/xiangwan-api");
const { createExternalResourcePageDefinition } = require("../external-resource/index");

const INSTANCE_ID = "11111111-1111-4111-8111-111111111111";
const NEXT_INSTANCE_ID = "22222222-2222-4222-8222-222222222222";
const SESSION_ID = "33333333-3333-4333-8333-333333333333";
const BLOCK_ID = "44444444-4444-4444-8444-444444444444";

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

test("returning from a resource revalidates a withdrawn review and clears old publication data", async () => {
  let published = true,
    reads = 0;
  const page = createActivityReviewPageDefinition({
    async getPublicReview() {
      reads++;
      if (!published) throw Object.assign(new Error("回顾已取消发布"), { statusCode: 404 });
      return {
        instance_id: INSTANCE_ID,
        instance_title: "旧公开回顾",
        documents: [],
        content_blocks: [],
      };
    },
  });
  page.setData = (patch) => Object.assign(page.data, patch);
  page.onLoad({ instance_id: INSTANCE_ID });
  page.onShow();
  await flush();
  assert.equal(reads, 1, "initial show must not duplicate the load");
  assert.equal(page.data.review.instanceTitle, "旧公开回顾");
  page.onHide();
  published = false;
  page.onShow();
  await flush();
  assert.equal(reads, 2);
  assert.equal(page.data.review, null);
  assert.match(page.data.errorMessage, /取消发布/);
  assert.equal(page.onShareAppMessage().title, "享玩 AI 活动回顾");
});

for (const [name, createPage] of [
  ["review", createActivityReviewPageDefinition],
  ["external", createExternalResourcePageDefinition],
]) {
  test(`${name} ignores a hidden read and an older response after return`, async () => {
    const pending = [];
    const page = createPage({
      getPublicReview: () => new Promise((resolve) => pending.push(resolve)),
    });
    page.setData = (patch) => Object.assign(page.data, patch);
    page.onLoad({ instance_id: INSTANCE_ID, block_id: BLOCK_ID });
    page.onShow();
    page.onHide();
    page.onShow();
    const response = (title) => ({
      instance_id: INSTANCE_ID,
      instance_title: title,
      content_blocks: [],
      documents: [
        {
          blocks: [
            {
              block_id: BLOCK_ID,
              type: "link",
              availability: "available",
              external_url: `https://example.com/${title}`,
            },
          ],
        },
      ],
    });
    pending[1](response("current"));
    await flush();
    pending[0](response("old"));
    await flush();
    if (name === "review") assert.equal(page.data.review.instanceTitle, "current");
    else assert.equal(page.data.url, "https://example.com/current");
    page.onHide();
    assert.equal(page._active, false);
    if (name === "external") assert.equal(page.data.url, "");
  });
}

test("invalid review entry has a usable past-activities exit without retrying an invalid identity", async (t) => {
  let reads = 0;
  let stopped = 0;
  const navigations = [];
  global.wx = {
    stopPullDownRefresh() {
      stopped++;
    },
    switchTab({ url }) {
      navigations.push(url);
    },
  };
  t.after(() => delete global.wx);
  const page = createActivityReviewPageDefinition({
    async getPublicReview() {
      reads++;
    },
  });
  page.setData = (patch) => Object.assign(page.data, patch);
  page.onLoad({ instance_id: "invalid" });
  page.retry();
  await page.onPullDownRefresh();
  page.browsePastActivities();
  assert.equal(reads, 0);
  assert.equal(stopped, 1);
  assert.equal(page.data.canRetry, false);
  assert.equal(page.data.errorMessage, "回顾链接已失效，请从往期活动重新打开");
  assert.equal(page.data.loading, false);
  assert.deepEqual(navigations, ["/pages/past-activities/index"]);
});

test("review gallery keeps published order, deduplicates the hero and excludes failed or unavailable images", (t) => {
  const calls = [];
  global.wx = { previewImage: (value) => calls.push(value) };
  t.after(() => {
    delete global.wx;
  });
  const page = createActivityReviewPageDefinition();
  page._active = true;
  page.data.loading = false;
  page.setData = (value) => Object.assign(page.data, value);
  page.data.review = {
    heroImageUrl: "one",
    contentBlocks: [{ isImage: true, imageUrl: "two" }],
    documents: [
      {
        blocks: [
          { available: true, isImage: true, mediaUrl: "one" },
          { available: false, isImage: true, mediaUrl: "hidden" },
          { available: true, isImage: true, mediaUrl: "three" },
        ],
      },
    ],
  };
  page.handleMediaError({ currentTarget: { dataset: { revision: 0, url: "two" } } });
  page.previewReviewImage({ currentTarget: { dataset: { revision: 0, url: "three" } } });
  assert.equal(calls[0].current, "three");
  assert.deepEqual(calls[0].urls, ["one", "three"]);
  page.previewReviewImage({ currentTarget: { dataset: { revision: 0, url: "hidden" } } });
  page.previewReviewImage({ currentTarget: { dataset: { revision: 0, url: "two" } } });
  assert.equal(calls.length, 1);
});

test("refreshing a review isolates errors, retry and preview for the same public image", (t) => {
  const calls = [];
  global.wx = { previewImage: (options) => calls.push(options) };
  t.after(() => {
    delete global.wx;
  });
  const page = createActivityReviewPageDefinition();
  page._active = true;
  page.setData = (patch) => Object.assign(page.data, patch);
  const url = "https://example.com/review.png";
  const review = { contentBlocks: [{ isImage: true, imageUrl: url }], documents: [] };
  Object.assign(page.data, { loading: false, review, reviewRenderVersion: 4 });
  const event = (revision) => ({ currentTarget: { dataset: { revision, url } } });
  page.previewReviewImage(event(4));
  assert.equal(calls.length, 1);

  Object.assign(page.data, { review: { ...review }, reviewRenderVersion: 5 });
  page.handleMediaError(event(4));
  page.previewReviewImage(event(4));
  calls[0].fail();
  assert.deepEqual(page.data.failedImages, {});
  assert.equal(calls.length, 1);
  assert.equal(page.data.resourceErrorMessage, "");

  page.handleMediaError(event(5));
  page.retryMedia(event(4));
  assert.equal(page.data.failedImages[url], true);
  page.retryMedia(event(5));
  page.previewReviewImage(event(5));
  assert.deepEqual(page.data.failedImages, {});
  assert.equal(calls[1].current, url);
});

test("review download suppresses duplicate taps and cannot open a document after unload", (t) => {
  let download;
  let starts = 0;
  let aborted = 0;
  const opened = [];
  global.getApp = () => ({ globalData: { apiBaseUrl: "https://api.example.com" } });
  global.wx = {
    downloadFile: (options) => {
      download = options;
      starts++;
      return { abort: () => aborted++ };
    },
    openDocument: (value) => opened.push(value),
  };
  t.after(() => {
    delete global.wx;
    delete global.getApp;
  });
  const page = createActivityReviewPageDefinition();
  page._active = true;
  page.data.loading = false;
  page.setData = (value) => Object.assign(page.data, value);
  const event = {
    currentTarget: {
      dataset: { url: `https://api.example.com/api/v1/xiangwan/media/${INSTANCE_ID}` },
    },
  };
  page.openMediaResource(event);
  page.openMediaResource(event);
  assert.equal(starts, 1);
  assert.equal(page.data.downloading, true);
  download.complete();
  assert.equal(page.data.downloading, false);
  page.openMediaResource(event);
  assert.equal(starts, 2);
  page.onUnload();
  download.success({ statusCode: 200, tempFilePath: "file.pdf" });
  assert.equal(aborted, 1);
  assert.deepEqual(opened, []);
});

test("admin-published review passes the real API validator before rendering and opening Channels", async (t) => {
  const calls = [];
  const navigations = [];
  const opens = [];
  const imagePath = "/api/v1/xiangwan/covers/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png";
  global.getApp = () => ({ globalData: { apiBaseUrl: "https://api.example.com" } });
  global.wx = {
    navigateTo: ({ url }) => navigations.push(url),
    openChannelsActivity: (options) => opens.push(options),
    stopPullDownRefresh() {},
  };
  t.after(() => {
    delete global.getApp;
    delete global.wx;
  });
  const response = {
    series_id: NEXT_INSTANCE_ID,
    series_title: "AI 圆桌派",
    successful_published_instance_count: 1,
    historical_registration_count: 4,
    instance_id: INSTANCE_ID,
    instance_title: "第一期圆桌派",
    instance_status: "completed",
    activity_type: "ai_roundtable",
    publication_version: 1,
    published_at: "2026-10-04T01:51:59Z",
    completed_at: "2026-10-07T06:43:59Z",
    content_blocks: [],
    documents: [
      {
        ordered: true,
        relation_id: SESSION_ID,
        scope: "instance_review",
        title: "活动回顾",
        blocks: [
          { block_id: INSTANCE_ID, type: "heading", availability: "available", text: "精彩瞬间" },
          {
            block_id: SESSION_ID,
            type: "image",
            availability: "available",
            external_url: imagePath,
          },
          {
            block_id: BLOCK_ID,
            type: "link",
            availability: "available",
            video_channel: { finder_user_name: "sphExampleID", feed_id: "900719925474099312345" },
          },
        ],
      },
    ],
    next_instance: { action: "unavailable", candidate_session_ids: [] },
  };
  const api = createXiangwanApi({
    async request(options) {
      calls.push(options);
      if (options.url.endsWith("/activity-types"))
        return { items: [{ code: "ai_roundtable", name: "AI 圆桌派" }] };
      return response;
    },
  });
  const page = createActivityReviewPageDefinition(api);
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };
  page.onLoad({ instance_id: INSTANCE_ID, session_id: SESSION_ID });
  await flush();

  assert.equal(page.data.loading, false);
  assert.equal(page.data.errorMessage, "");
  assert.equal(page.data.review.heroImageUrl, `https://api.example.com${imagePath}`);
  assert.equal(page.data.review.documents[0].kind, "mixed");
  assert.equal(page.data.review.documents[0].blocks[0].isHeading, true);
  assert.equal(page.data.review.documents[0].blocks[2].hasVideoChannel, true);
  assert.equal(
    page.onShareAppMessage().path,
    `/pages/activity-review/index?instance_id=${INSTANCE_ID}`,
  );
  page.openExternalResource({ currentTarget: { dataset: { blockId: BLOCK_ID } } });
  assert.equal(
    navigations[0],
    `/pages/external-resource/index?instance_id=${INSTANCE_ID}&block_id=${BLOCK_ID}`,
  );

  const resourcePage = createExternalResourcePageDefinition(api);
  resourcePage.setData = (changes) => {
    resourcePage.data = { ...resourcePage.data, ...changes };
  };
  resourcePage.onLoad({ instance_id: INSTANCE_ID, block_id: BLOCK_ID });
  await flush();
  assert.equal(resourcePage.data.errorMessage, "");
  assert.equal(opens.length, 0);
  resourcePage.openVideoChannel();
  assert.equal(opens[0].finderUserName, "sphExampleID");
  assert.equal(opens[0].feedId, "900719925474099312345");
  assert.equal(calls.length, 3);
  assert.ok(
    calls.every(
      (call) =>
        call.authMode === "none" &&
        [
          `/api/v1/xiangwan/instances/${INSTANCE_ID}/review`,
          "/api/v1/xiangwan/activity-types",
        ].includes(call.url),
    ),
  );
});

test("activity review loads exact Instance and preserves explicit next-Session choice", async (t) => {
  const calls = [];
  const navigations = [];
  global.getApp = () => ({ globalData: { apiBaseUrl: "https://api.example.com" } });
  global.wx = {
    navigateTo: ({ url }) => navigations.push(url),
    stopPullDownRefresh() {},
  };
  t.after(() => {
    delete global.getApp;
    delete global.wx;
  });
  const page = createActivityReviewPageDefinition({
    async getPublicReview(instanceId, ...extraArguments) {
      calls.push({ instanceId, extraArguments });
      return {
        instance_id: instanceId,
        instance_title: "第一期",
        content_blocks: [{ type: "text", title: "简介", body: "本期内容" }],
        documents: [],
        next_instance: {
          action: "session_selection_required",
          instance_id: NEXT_INSTANCE_ID,
          candidate_session_ids: ["a", "b"],
        },
      };
    },
  });
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };
  page.onLoad({ instance_id: INSTANCE_ID });
  await flush();
  page.openNextInstance();
  assert.deepEqual(calls, [{ instanceId: INSTANCE_ID, extraArguments: [] }]);
  assert.equal(navigations[0], `/pages/session-collection/index?instance_id=${NEXT_INSTANCE_ID}`);
  assert.equal(navigations.length, 1);
  assert.deepEqual(page.data.review.contentBlocks, [
    { type: "text", title: "简介", body: "本期内容", isText: true, isImage: false },
  ]);
});

test("activity review rejects a malformed deep link before dispatch", () => {
  let calls = 0;
  const page = createActivityReviewPageDefinition({
    async getPublicReview() {
      calls += 1;
      return {};
    },
  });
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };
  page.onLoad({ instance_id: "not-an-instance" });
  assert.equal(calls, 0);
  assert.equal(page.data.loading, false);
  assert.match(page.data.errorMessage, /回顾链接已失效/);
});

test("activity review routes external links by trusted block identity", (t) => {
  const navigations = [];
  global.wx = {
    navigateTo(options) {
      navigations.push(options.url);
    },
  };
  t.after(() => {
    delete global.wx;
  });
  const page = createActivityReviewPageDefinition();
  page._active = true;
  page._instanceId = INSTANCE_ID;
  page.data.loading = false;
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };

  page.openExternalResource({ currentTarget: { dataset: { blockId: BLOCK_ID } } });

  assert.deepEqual(navigations, [
    `/pages/external-resource/index?instance_id=${INSTANCE_ID}&block_id=${BLOCK_ID}`,
  ]);
});

test("activity review reports file download failures instead of failing silently", (t) => {
  global.getApp = () => ({ globalData: { apiBaseUrl: "https://api.example.com" } });
  global.wx = {
    downloadFile({ fail }) {
      fail(new Error("network unavailable"));
    },
  };
  t.after(() => {
    delete global.getApp;
    delete global.wx;
  });
  const page = createActivityReviewPageDefinition();
  page._active = true;
  page.data.loading = false;
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };

  page.openMediaResource({
    currentTarget: {
      dataset: {
        url: "https://api.example.com/api/v1/xiangwan/media/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222/33333333-3333-4333-8333-333333333333",
      },
    },
  });

  assert.equal(page.data.resourceErrorMessage, "文件下载失败，请稍后重试");
});

test("activity review removes a failed hero image and keeps the text review", () => {
  const page = createActivityReviewPageDefinition();
  page._active = true;
  page.data.loading = false;
  page.data.review = { instanceTitle: "第一期", heroImageUrl: "https://cdn.example/hero.webp" };
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };

  page.handleMediaError({ currentTarget: { dataset: { revision: 0, mediaKind: "hero" } } });

  assert.equal(page.data.review.heroImageUrl, "");
  assert.equal(page.data.resourceErrorMessage, "回顾封面暂不可用，已切换为文字内容。");
});

test("retrying one failed media leaves other failures and the readable review intact", (t) => {
  const page = createActivityReviewPageDefinition();
  page._active = true;
  page.setData = (patch) => Object.assign(page.data, patch);
  const review = { contentBlocks: [], documents: [] };
  page.data = { ...page.data, loading: false, review };
  page.handleMediaError({ currentTarget: { dataset: { revision: 0, url: "image-a" } } });
  page.handleMediaError({ currentTarget: { dataset: { revision: 0, url: "audio-b" } } });
  assert.equal(page.data.resourceErrorMessage, "");
  page.retryMedia({ currentTarget: { dataset: { revision: 0, url: "image-a" } } });
  assert.deepEqual(page.data.failedImages, { "audio-b": true });
  assert.equal(page.data.review, review);
  page.data.loading = true;
  page.retryMedia({ currentTarget: { dataset: { revision: 0, url: "audio-b" } } });
  assert.deepEqual(page.data.failedImages, { "audio-b": true });
});

test("file loading and errors belong to the tapped resource, duplicate taps stay guarded", (t) => {
  let download;
  let requests = 0;
  global.getApp = () => ({ globalData: { apiBaseUrl: "https://api.example.com" } });
  global.wx = {
    downloadFile(options) {
      download = options;
      requests++;
      return { abort() {} };
    },
  };
  t.after(() => {
    delete global.getApp;
    delete global.wx;
  });
  const page = createActivityReviewPageDefinition();
  page._active = true;
  page.setData = (patch) => Object.assign(page.data, patch);
  page.data.loading = false;
  const event = {
    currentTarget: {
      dataset: {
        blockId: BLOCK_ID,
        url: `https://api.example.com/api/v1/xiangwan/media/${INSTANCE_ID}`,
      },
    },
  };
  page.openMediaResource(event);
  page.openMediaResource(event);
  assert.equal(requests, 1);
  assert.equal(page.data.downloadingBlockId, BLOCK_ID);
  download.fail();
  download.complete();
  assert.match(page.data.resourceErrors[BLOCK_ID], /文件下载失败/);
  assert.equal(page.data.resourceErrorMessage, "");
  assert.equal(page.data.downloadingBlockId, "");
  page.openMediaResource(event);
  assert.equal(page.data.resourceErrors[BLOCK_ID], "");
  page.onHide();
  download.fail();
  download.complete();
  assert.equal(page.data.resourceErrors[BLOCK_ID], "");
});
