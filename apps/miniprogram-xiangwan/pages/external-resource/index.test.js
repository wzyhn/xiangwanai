"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { createExternalResourcePageDefinition, resolveExternalResourceUrl } = require("./index");

const INSTANCE_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const BLOCK_ID = "33333333-3333-4333-8333-333333333333";
const WORK_ID = "44444444-4444-4444-8444-444444444444";

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

test("return from video rechecks publication and ignores an older native failure", async (t) => {
  const opened = [];
  global.wx = { openChannelsActivity: (options) => opened.push(options) };
  t.after(() => delete global.wx);
  let published = true,
    reads = 0;
  const page = createExternalResourcePageDefinition({
    async getPublicReview() {
      reads++;
      return {
        documents: [
          {
            blocks: published
              ? [
                  {
                    block_id: BLOCK_ID,
                    type: "link",
                    availability: "available",
                    video_channel: { finder_user_name: "sphExampleID", feed_id: "123456" },
                  },
                ]
              : [],
          },
        ],
      };
    },
  });
  page.setData = (patch) => Object.assign(page.data, patch);
  page.onLoad({ instance_id: INSTANCE_ID, block_id: BLOCK_ID });
  page.onShow();
  await flush();
  assert.equal(reads, 1);
  page.openVideoChannel();
  assert.equal(opened.length, 1);
  page.onHide();
  assert.equal(page.data.videoChannel, null);
  assert.equal(page.data.loading, true, "hidden resources must not render an empty web-view");
  published = false;
  page.onShow();
  await flush();
  const message = page.data.errorMessage;
  opened[0].fail();
  assert.equal(
    page.data.errorMessage,
    message,
    "old callback must not replace the latest publication result",
  );
  page.openVideoChannel();
  assert.equal(reads, 2);
  assert.equal(opened.length, 1);
  assert.equal(page.data.videoChannel, null);
  assert.match(page.data.errorMessage, /失效/);
});

test("native video uses exact string IDs from the fresh published block and explicit tap", async (t) => {
  const opens = [];
  global.wx = { openChannelsActivity: (options) => opens.push(options) };
  t.after(() => {
    delete global.wx;
  });
  let published = true;
  const page = createExternalResourcePageDefinition({
    async getPublicReview() {
      return {
        documents: [
          {
            blocks: published
              ? [
                  {
                    block_id: BLOCK_ID,
                    type: "link",
                    availability: "available",
                    video_channel: {
                      finder_user_name: "sphExampleID",
                      feed_id: "900719925474099312345",
                    },
                  },
                ]
              : [],
          },
        ],
      };
    },
  });
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };
  page.onLoad({ instance_id: INSTANCE_ID, block_id: BLOCK_ID });
  await flush();
  assert.equal(opens.length, 0);
  assert.equal(page.data.url, "");
  page.openVideoChannel();
  assert.equal(opens[0].finderUserName, "sphExampleID");
  assert.equal(opens[0].feedId, "900719925474099312345");
  published = false;
  await page.loadResource();
  page.openVideoChannel();
  assert.equal(opens.length, 1);
  assert.equal(page.data.videoChannel, null);
  assert.match(page.data.errorMessage, /失效/);
});

test("malformed native IDs and unavailable blocks never open a video or web view", async (t) => {
  global.wx = { openChannelsActivity: () => assert.fail("invalid resource opened") };
  t.after(() => {
    delete global.wx;
  });
  for (const block of [
    { availability: "available", video_channel: { finder_user_name: "sphExample", feed_id: "" } },
    {
      availability: "available",
      external_url: "https://feishu.cn/docx/1",
      video_channel: { finder_user_name: "sphExample", feed_id: "123" },
    },
    {
      availability: "policy_blocked",
      video_channel: { finder_user_name: "sphExample", feed_id: "123" },
    },
  ]) {
    const page = createExternalResourcePageDefinition({
      async getPublicReview() {
        return { documents: [{ blocks: [{ block_id: BLOCK_ID, type: "link", ...block }] }] };
      },
    });
    page.setData = (changes) => {
      page.data = { ...page.data, ...changes };
    };
    page.onLoad({ instance_id: INSTANCE_ID, block_id: BLOCK_ID });
    await flush();
    page.openVideoChannel();
    assert.equal(page.data.url, "");
    assert.equal(page.data.videoChannel, null);
    assert.match(page.data.errorMessage, /失效/);
  }
});

test("external resource page resolves an exact server-approved review block", async () => {
  const calls = [];
  const page = createExternalResourcePageDefinition({
    async getPublicReview(instanceId, sessionId) {
      calls.push({ instanceId, sessionId });
      return {
        documents: [
          {
            blocks: [
              {
                block_id: BLOCK_ID,
                type: "link",
                availability: "available",
                external_url: "https://docs.example.com/activity?id=1",
              },
            ],
          },
        ],
      };
    },
  });
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };

  page.onLoad({ instance_id: INSTANCE_ID, session_id: SESSION_ID, block_id: BLOCK_ID });
  await flush();

  assert.deepEqual(calls, [{ instanceId: INSTANCE_ID, sessionId: SESSION_ID }]);
  assert.equal(page.data.url, "https://docs.example.com/activity?id=1");
  assert.equal(page.data.errorMessage, "");
  assert.equal(page.data.loading, false);
});

test("external resource page rejects a crafted raw URL without calling the API", () => {
  let calls = 0;
  const page = createExternalResourcePageDefinition({
    async getPublicReview() {
      calls += 1;
      return {};
    },
  });
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };

  page.onLoad({ url: encodeURIComponent("https://evil.example/path") });
  page.onShow();
  page.onHide();
  page.onShow();
  page.retry();
  assert.equal(page.data.canRetry, false);

  assert.equal(calls, 0);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.url, "");
  assert.match(page.data.errorMessage, /失效/);
});

test("external resource resolution fails closed for blocked or duplicate blocks", () => {
  const blocked = {
    documents: [
      {
        blocks: [
          {
            block_id: BLOCK_ID,
            type: "link",
            availability: "policy_blocked",
            external_url: "https://blocked.example/path",
          },
        ],
      },
    ],
  };
  assert.equal(resolveExternalResourceUrl(blocked, BLOCK_ID), "");
  assert.equal(
    resolveExternalResourceUrl(
      { documents: [...blocked.documents, ...blocked.documents] },
      BLOCK_ID,
    ),
    "",
  );
});

test("resource recovery returns to its exact review, preserves its stack and rejects unrelated history", async (t) => {
  const navigation = [];
  global.wx = {
    navigateBack: (options) => navigation.push(["back", options.delta]),
    redirectTo: ({ url }) => navigation.push(["redirect", url]),
    switchTab: ({ url }) => navigation.push(["tab", url]),
  };
  t.after(() => {
    delete global.wx;
    delete global.getCurrentPages;
  });
  const page = createExternalResourcePageDefinition({
    getPublicReview: async () => ({ documents: [] }),
  });
  page.setData = (patch) => Object.assign(page.data, patch);
  page.onLoad({ instance_id: INSTANCE_ID, block_id: BLOCK_ID });
  await flush();
  assert.equal(page.data.returnLabel, "返回活动回顾");
  global.getCurrentPages = () => [
    { route: "pages/activity-review/index", options: { instance_id: INSTANCE_ID } },
    {},
  ];
  page.returnToSource();
  global.getCurrentPages = () => [
    { route: "pages/activity-review/index", options: { instance_id: SESSION_ID } },
    {},
  ];
  page.returnToSource();
  assert.deepEqual(navigation, [
    ["back", 1],
    ["redirect", `/pages/activity-review/index?instance_id=${INSTANCE_ID}`],
  ]);
});

test("ambiguous Work context stays invalid across show and offers the Past exit only", (t) => {
  const navigations = [];
  global.wx = {
    redirectTo: ({ url }) => navigations.push(url),
    switchTab: ({ url }) => navigations.push(url),
  };
  t.after(() => delete global.wx);
  const page = createExternalResourcePageDefinition({
    getPublicWork: () => assert.fail("an ambiguous resource was requested"),
    getPublicReview: () => assert.fail("an ambiguous resource was requested"),
  });
  page.setData = (patch) => Object.assign(page.data, patch);
  page.onLoad({ work_id: WORK_ID, instance_id: INSTANCE_ID, block_id: BLOCK_ID });
  page.onShow();
  page.onHide();
  page.onShow();
  page.retry();
  page.returnToSource();
  assert.equal(page.data.loading, false);
  assert.equal(page.data.canRetry, false);
  assert.equal(page.data.returnLabel, "浏览往期活动");
  assert.deepEqual(navigations, ["/pages/past-activities/index"]);
});

test("a Work WebView error can clear only its own visible resource generation", async (t) => {
  const calls = [];
  const navigations = [];
  const url = "https://example.com/approved";
  global.wx = { redirectTo: ({ url: next }) => navigations.push(next) };
  t.after(() => delete global.wx);
  const page = createExternalResourcePageDefinition({
    async getPublicWork(id) {
      calls.push(id);
      return {
        documents: [
          {
            blocks: [
              { block_id: BLOCK_ID, type: "link", availability: "available", external_url: url },
            ],
          },
        ],
      };
    },
  });
  page.setData = (patch) => Object.assign(page.data, patch);
  page.onLoad({ work_id: WORK_ID, block_id: BLOCK_ID });
  page.onShow();
  await flush();
  const previousVersion = page.data.webViewVersion;
  assert.equal(page.data.url, url);

  page.onHide();
  page.onShow();
  await flush();
  const latestVersion = page.data.webViewVersion;
  assert.equal(page.data.url, url);
  assert.notEqual(latestVersion, previousVersion);
  const errorEvent = (version) => ({ currentTarget: { dataset: { version } } });
  page.handleWebViewError(errorEvent(previousVersion));
  assert.equal(page.data.url, url);
  page.handleWebViewError(errorEvent(latestVersion));
  assert.equal(page.data.url, "");
  assert.match(page.data.errorMessage, /返回作品详情/);
  assert.equal(page.data.returnLabel, "返回作品详情");
  page.returnToSource();
  assert.deepEqual(navigations, [`/pages/work-detail/index?work_id=${WORK_ID}`]);
  page.onUnload();
  page.data.errorMessage = "";
  page.handleWebViewError(errorEvent(latestVersion));
  assert.equal(page.data.errorMessage, "");
  assert.deepEqual(calls, [WORK_ID, WORK_ID]);
});

test("each approved resource generation mounts a separately keyed native WebView", () => {
  const template = readFileSync(join(__dirname, "index.wxml"), "utf8");
  const nativeWebView = template.match(/<web-view\b[^>]*>/s)?.[0];
  assert.match(nativeWebView, /wx:for="{{\[webViewVersion\]}}"/);
  assert.match(nativeWebView, /wx:key="\*this"/);
  assert.match(nativeWebView, /data-version="{{version}}"/);
  assert.match(nativeWebView, /binderror="handleWebViewError"/);
});
