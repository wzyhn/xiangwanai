"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { createMyBenefitsPageDefinition } = require("./index");

test.beforeEach(() => {
  global.getApp = () => ({
    globalData: { principalId: "11111111-1111-4111-8111-111111111111" },
    weconqAuth: { hasValidSession: () => true },
  });
});
test.afterEach(() => {
  delete global.getApp;
});

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function attachSetData(page) {
  page.setData = (changes) => {
    page.data = { ...page.data, ...changes };
  };
}

function emptyBenefits() {
  return {
    has_host_identity: false,
    current_roles: [],
    role_history: [],
    host_rules: { state: "pending" },
    can_apply_for_host: false,
    host_application_history: [],
    host_contribution_count: 0,
    host_contribution_history: [],
    identity_history_available: false,
  };
}

test("My Benefits waits for hydration and never triggers login on entry", async (t) => {
  let resolveRuntime;
  let loginCalls = 0;
  let benefitCalls = 0;
  const app = {
    runtimeReady: new Promise((resolve) => {
      resolveRuntime = resolve;
    }),
    weconqAuth: { hasValidSession: () => false },
    async ensureAuthenticated() {
      loginCalls += 1;
    },
  };
  global.getApp = () => app;
  t.after(() => delete global.getApp);
  const page = createMyBenefitsPageDefinition({
    async getMyBenefits() {
      benefitCalls += 1;
      return emptyBenefits();
    },
  });
  attachSetData(page);
  page.onLoad();
  page.onShow();

  resolveRuntime(true);
  await flush();

  assert.equal(loginCalls, 0);
  assert.equal(benefitCalls, 0);
  assert.equal(page.data.needsLogin, true);
});

test("My Benefits reloads the owner-scoped snapshot for an authenticated user", async (t) => {
  let calls = 0;
  const app = {
    globalData: { principalId: "11111111-1111-4111-8111-111111111111" },
    runtimeReady: Promise.resolve(),
    weconqAuth: { hasValidSession: () => true },
  };
  global.getApp = () => app;
  t.after(() => delete global.getApp);
  const page = createMyBenefitsPageDefinition({
    async getMyBenefits() {
      calls += 1;
      return emptyBenefits();
    },
  });
  attachSetData(page);
  page.onLoad();
  page.onShow();
  await flush();
  await flush();

  assert.equal(calls, 1);
  assert.equal(page.data.needsLogin, false);
  assert.equal(page.data.benefits.identityHistoryAvailable, false);
});

test("My Benefits removes private facts when the account loses authorization", async () => {
  const page = createMyBenefitsPageDefinition({
    async getMyBenefits() {
      throw Object.assign(new Error("principal inactive"), { statusCode: 403 });
    },
  });
  attachSetData(page);
  page._active = true;
  page.data.benefits = { identityHistoryAvailable: true };

  await page.loadBenefits();

  assert.equal(page.data.benefits, null);
  assert.equal(page.data.needsLogin, false);
  assert.match(page.data.errorMessage, /账号/);
});

test("My Benefits does not retain an old account's identity after a failed refresh", async () => {
  let principalId = "11111111-1111-4111-8111-111111111111";
  const app = {
    weconqAuth: { hasValidSession: () => true },
    getXiangwanAuthBinding: () => ({ principalId, generation: 1 }),
  };
  global.getApp = () => app;
  let failing = false;
  const page = createMyBenefitsPageDefinition({
    async getMyBenefits() {
      if (failing) throw new Error("offline");
      return emptyBenefits();
    },
  });
  attachSetData(page);
  page._active = true;
  await page.loadBenefits();
  assert.ok(page.data.benefits);
  failing = true;
  principalId = "22222222-2222-4222-8222-222222222222";
  await page.loadBenefits();
  assert.equal(page.data.benefits, null);
  assert.match(page.data.errorMessage, /加载失败/);
});

test("My Benefits renders the published rules and TDesign entry without fixed reward copy", () => {
  const template = readFileSync(join(__dirname, "index.wxml"), "utf8");
  assert.match(template, /{{benefits\.hostRules\.requirements}}/);
  assert.match(template, /{{benefits\.hostRules\.benefits}}/);
  assert.match(template, /社区尚未发布主理人申请规则/);
  assert.match(template, /<t-cell[^>]*bind:click="openPeopleBinding"/s);
  assert.match(template, /<t-tag[^>]*>\s*{{item\.roleLabel}}/s);
  assert.doesNotMatch(template, /专题活动免费券|免报名费|累计主持\s*5/);
});

test("only the latest benefits read stops pull-down refresh", async (t) => {
  const pending = [];
  let stops = 0;
  global.wx = { stopPullDownRefresh: () => stops++ };
  t.after(() => delete global.wx);
  const page = createMyBenefitsPageDefinition({
    getMyBenefits: () => new Promise((resolve) => pending.push(resolve)),
  });
  attachSetData(page);
  page.onLoad();
  const first = page.onPullDownRefresh();
  const latest = page.onPullDownRefresh();
  pending[0](emptyBenefits());
  await first;
  assert.equal(stops, 0);
  assert.equal(page.data.loading, true);
  pending[1](emptyBenefits());
  await latest;
  assert.equal(stops, 1);
  assert.equal(page.data.loading, false);
});
