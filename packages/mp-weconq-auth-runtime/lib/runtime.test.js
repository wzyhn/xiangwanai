"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createWeconqAuthRuntime } = require("./runtime");

function createFakeSessionStore(initial = {}) {
  const state = {
    apiBaseUrl: "",
    accessToken: "",
    accessTokenExpiresAt: "",
    principalId: "",
    openId: "",
    profile: null,
    productState: null,
    nextStep: "none",
    ...initial,
  };

  return {
    __state: state,
    readApiBaseUrl() {
      return state.apiBaseUrl;
    },
    readAccessToken() {
      return state.accessToken;
    },
    readAccessTokenExpiresAt() {
      return state.accessTokenExpiresAt;
    },
    readPrincipalId() {
      return state.principalId;
    },
    readOpenId() {
      return state.openId;
    },
    readProfile() {
      return state.profile;
    },
    readProductState() {
      return state.productState;
    },
    readNextStep() {
      return state.nextStep;
    },
    setAuthSession(session = {}) {
      state.accessToken = String(session.accessToken || session.token || "").trim();
      state.accessTokenExpiresAt = String(session.expiresAt || session.expires_at || "").trim();
      state.principalId = String(session.principalId || session.principal_id || "").trim();
      state.openId = String(session.openId || session.openid || session.open_id || "").trim();
      state.profile =
        session.profile && typeof session.profile === "object" ? session.profile : null;
      state.productState = session.productState || session.product_state || null;
      state.nextStep = String(session.nextStep || session.next_step || "none").trim() || "none";
      return { ...state };
    },
    setProfile(profile) {
      state.profile = profile;
      return profile;
    },
    clearAuthSession() {
      state.accessToken = "";
      state.accessTokenExpiresAt = "";
      state.principalId = "";
      state.openId = "";
      state.profile = null;
      state.productState = null;
      state.nextStep = "none";
    },
    isAccessTokenValid() {
      return !!state.accessToken;
    },
  };
}

test("runtime clears stale auth state when verify returns 404 for the current auth endpoint", async () => {
  const sessionStore = createFakeSessionStore({
    accessToken: "token-1",
    principalId: "principal-1",
  });
  const runtime = createWeconqAuthRuntime({
    activate: false,
    app: { globalData: {} },
    sessionStore,
    client: {
      verifySession: async () => {
        const error = new Error("request failed with status 404");
        error.statusCode = 404;
        throw error;
      },
      getCurrentProfile: async () => null,
    },
    productName: "纸飞机",
  });

  const snapshot = await runtime.hydrate({
    verify: true,
  });

  assert.equal(snapshot.accessToken, "");
  assert.equal(sessionStore.__state.principalId, "");
  assert.equal(sessionStore.__state.profile, null);
});

test("unified verification refreshes account data using its renewed credential", async () => {
  const principalId = "11111111-1111-4111-8111-111111111111";
  const sessionStore = createFakeSessionStore({ accessToken: "original-token", principalId });
  let readToken;
  const runtime = createWeconqAuthRuntime({
    activate: false,
    app: { globalData: {} },
    appId: "APP_ID_PLACEHOLDER",
    baseUrl: "https://api.example.invalid",
    productCode: "wq-study",
    sessionStore,
    client: {
      verifySession: async () => ({ token: "renewed-token" }),
      getAccount: async ({ token }) => {
        readToken = token;
        return {
          authority_id: "11111111-1111-4111-8111-111111111112",
          principal_id: principalId,
          product_code: "wq-study",
          nickname: "更新昵称",
          global_nickname: "更新昵称",
          nickname_mode: "inherit",
          nickname_revision: 1,
          product_nickname_revision: 0,
          avatar_revision: 0,
          avatar_url: "",
          avatar_review_status: "none",
        };
      },
    },
  });
  const session = await runtime.verifySession();
  assert.equal(readToken, "renewed-token");
  assert.equal(session.accessToken, "renewed-token");
  assert.equal(session.profile.nickname, "更新昵称");
});

test("a Compass session can succeed when the optional account projection route is absent", async () => {
  const principalId = "11111111-1111-4111-8111-111111111111";
  const sessionStore = createFakeSessionStore();
  const reads = [];
  const missing = Object.assign(new Error("not found"), { statusCode: 404 });
  const runtime = createWeconqAuthRuntime({
    activate: false,
    app: { globalData: {} },
    appId: "compass",
    baseUrl: "https://api.example.invalid",
    productCode: "wq-compass",
    allowMissingAccountProjection: true,
    sessionStore,
    wx: { login: ({ success }) => success({ code: "test-code" }) },
    client: {
      loginWithWeChat: async () => ({
        token: "compass-token",
        principalId,
        profile: { principalId },
      }),
      getAccount: async () => {
        throw missing;
      },
      getCurrentProfile: async ({ token }) => {
        reads.push(token);
        return { principalId, nickname: "同一账号" };
      },
    },
  });
  const session = await runtime.login();
  assert.deepEqual(reads, ["compass-token"]);
  assert.equal(session.profile.nickname, "同一账号");
  assert.equal(session.profile.account, undefined);
  await assert.rejects(runtime.refreshAccountProfile(), (error) => error === missing);
});

test("a missing projection never accepts a different principal from the fallback Auth read", async () => {
  const store = createFakeSessionStore({ accessToken: "original", principalId: "principal-1" });
  const runtime = createWeconqAuthRuntime({
    activate: false,
    app: { globalData: {} },
    appId: "compass",
    baseUrl: "https://api.example.invalid",
    productCode: "wq-compass",
    allowMissingAccountProjection: true,
    sessionStore: store,
    client: {
      verifySession: async () => ({ token: "verified" }),
      getAccount: async () => {
        throw Object.assign(new Error("not found"), { statusCode: 404 });
      },
      getCurrentProfile: async () => ({ principalId: "alternate-principal" }),
    },
  });
  await assert.rejects(runtime.verifySession(), { code: "account_scope_mismatch" });
  assert.equal(runtime.hasValidSession(), false);
});

test("generic profile and verification reads preserve a newer unified avatar projection", async () => {
  for (const method of ["refreshProfile", "verifySession"]) {
    const principalId = "11111111-1111-4111-8111-111111111111";
    const account = {
      authority_id: "11111111-1111-4111-8111-111111111112",
      principal_id: principalId,
      product_code: "wq-study",
      nickname: "共享昵称",
      global_nickname: "共享昵称",
      nickname_mode: "inherit",
      nickname_revision: 1,
      product_nickname_revision: 0,
      avatar_revision: 2,
      avatar_url: "/approved",
      avatar_review_status: "published",
    };
    const sessionStore = createFakeSessionStore({
      accessToken: "current-token",
      principalId,
      profile: {
        nickname: account.nickname,
        avatarUrl: "https://api.example.invalid/approved",
        account,
      },
    });
    const runtime = createWeconqAuthRuntime({
      activate: false,
      app: { globalData: {} },
      appId: "APP_ID_PLACEHOLDER",
      baseUrl: "https://api.example.invalid",
      productCode: "wq-study",
      sessionStore,
      client: {
        verifySession: async () => ({ profile: { nickname: "旧资料", phone_verified: true } }),
        getCurrentProfile: async () => ({ nickname: "旧资料", phone_verified: true }),
        getAccount: async () => ({
          ...account,
          avatar_review_status: "pending",
          avatar_url: "/previous",
        }),
      },
    });
    const result = await runtime[method]();
    assert.equal(result.profile.account.avatar_review_status, "published", method);
    assert.equal(result.profile.avatarUrl, "https://api.example.invalid/approved", method);
    assert.equal(result.profile.phone_verified, true, method);
  }
});

test("runtime retries wechat login once with a fresh code after a retryable failure", async () => {
  const sessionStore = createFakeSessionStore();
  const loginPayloads = [];
  let wxLoginCalls = 0;
  let loginCalls = 0;
  const runtime = createWeconqAuthRuntime({
    activate: false,
    app: { globalData: {} },
    appId: "wx-community",
    sessionStore,
    wx: {
      login({ success }) {
        wxLoginCalls += 1;
        success({ code: `code-${wxLoginCalls}` });
      },
    },
    client: {
      async loginWithWeChat(payload) {
        loginCalls += 1;
        loginPayloads.push(payload);
        if (loginCalls === 1) {
          const error = new Error("微信登录服务暂时不可用，请稍后再试");
          error.statusCode = 500;
          error.code = 10006;
          throw error;
        }
        return {
          token: "token-2",
          principalId: "principal-2",
          openId: "openid-2",
          profile: {
            principalId: "principal-2",
            nickname: "测试同学",
          },
        };
      },
      getCurrentProfile: async () => null,
    },
    productName: "纸飞机",
  });

  const snapshot = await runtime.login();

  assert.equal(wxLoginCalls, 2);
  assert.equal(loginCalls, 2);
  assert.deepEqual(loginPayloads, [
    { appId: "wx-community", code: "code-1" },
    { appId: "wx-community", code: "code-2" },
  ]);
  assert.equal(snapshot.accessToken, "token-2");
  assert.equal(snapshot.principalId, "principal-2");
});

test("runtime does not retry wechat login for non-retryable request errors", async () => {
  const sessionStore = createFakeSessionStore();
  let wxLoginCalls = 0;
  let loginCalls = 0;
  const runtime = createWeconqAuthRuntime({
    activate: false,
    app: { globalData: {} },
    appId: "wx-community",
    sessionStore,
    wx: {
      login({ success }) {
        wxLoginCalls += 1;
        success({ code: `code-${wxLoginCalls}` });
      },
    },
    client: {
      async loginWithWeChat() {
        loginCalls += 1;
        const error = new Error("unsupported app_id");
        error.statusCode = 400;
        error.code = 10001;
        throw error;
      },
      getCurrentProfile: async () => null,
    },
    productName: "纸飞机",
  });

  await assert.rejects(runtime.login(), /unsupported app_id/);
  assert.equal(wxLoginCalls, 1);
  assert.equal(loginCalls, 1);
});
