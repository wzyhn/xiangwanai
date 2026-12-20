const test = require("node:test");
const assert = require("node:assert/strict");
const { createSessionStore, bootstrapSession } = require("./session");

function fixture(t, initial = {}) {
  const data = new Map(Object.entries(initial));
  const previous = global.wx;
  global.wx = {
    getStorageSync: (key) => data.get(key) || "",
    setStorageSync: (key, value) => data.set(key, value),
    removeStorageSync: (key) => data.delete(key),
  };
  t.after(() => {
    if (previous === undefined) delete global.wx;
    else global.wx = previous;
  });
  return data;
}

const origin = "https://community.example.test";
const old = {
  weconq_api_base_url: "https://previous.example.test",
  weconq_access_token: "previous-deployment-token",
  weconq_access_token_expires_at: "2099-01-01T00:00:00Z",
  weconq_principal_id: "previous-principal",
  weconq_openid: "previous-openid",
  weconq_profile: JSON.stringify({ id: "previous-principal", nickname: "private" }),
  weconq_product_state: JSON.stringify({ registered: true }),
  weconq_next_step: "complete_profile",
};

test("pinned release cannot reuse a previous deployment address or credentials", (t) => {
  const data = fixture(t, old);
  const snapshot = bootstrapSession({ defaultApiBaseUrl: origin, fixedApiBaseUrl: origin });
  assert.equal(snapshot.apiBaseUrl, origin);
  assert.equal(snapshot.accessToken, "");
  assert.equal(snapshot.principalId, "");
  assert.equal(snapshot.openId, "");
  assert.equal(snapshot.profile, null);
  assert.equal(snapshot.productState, null);
  assert.equal(snapshot.nextStep, "none");
  assert.equal(data.get("weconq_access_token"), "");
  assert.equal(snapshot.sessionStore.fixedApiBaseUrl, origin);
});

test("binding preserves credentials already stored for the exact deployment", (t) => {
  fixture(t, { ...old, weconq_api_base_url: origin });
  const store = createSessionStore({ fixedApiBaseUrl: origin });
  assert.equal(store.readAccessToken(), old.weconq_access_token);
  assert.equal(store.readPrincipalId(), old.weconq_principal_id);
  assert.equal(store.setApiBaseUrl(origin + "/"), origin);
  assert.throws(() => store.setApiBaseUrl("https://other.example.test"), /fixed API origin/);
  assert.equal(store.readAccessToken(), old.weconq_access_token);
});

test("unbound legacy credentials are not silently assigned to a new deployment", (t) => {
  const data = fixture(t, old);
  data.delete("weconq_api_base_url");
  assert.equal(createSessionStore({ fixedApiBaseUrl: origin }).readAccessToken(), "");
});

test("a failed credential purge leaves the old origin unbound and reads fail closed", (t) => {
  const data = fixture(t, old);
  const write = global.wx.setStorageSync;
  global.wx.setStorageSync = () => {
    throw new Error("storage failure");
  };
  const store = createSessionStore({ fixedApiBaseUrl: origin });
  assert.equal(store.readApiBaseUrl(), origin);
  assert.equal(store.readAccessToken(), "");
  assert.equal(store.readProfile(), null);
  assert.equal(data.get("weconq_api_base_url"), old.weconq_api_base_url);
  assert.throws(() => store.setAuthSession({ token: "new-token" }), /bind API origin/);
  assert.equal(data.get("weconq_access_token"), old.weconq_access_token);
  global.wx.setStorageSync = write;
  store.setAuthSession({ token: "new-token", principalId: "new-principal" });
  assert.equal(store.readAccessToken(), "new-token");
  assert.equal(store.readApiBaseUrl(), origin);
});

test("partial purge and unreadable storage never expose the old session", (t) => {
  const data = fixture(t, old);
  const write = global.wx.setStorageSync;
  global.wx.setStorageSync = (key, value) => {
    if (key === "weconq_profile") throw new Error("profile storage failure");
    write(key, value);
  };
  const store = createSessionStore({ fixedApiBaseUrl: origin });
  assert.equal(store.readAccessToken(), "");
  assert.equal(store.readProfile(), null);
  assert.equal(data.get("weconq_api_base_url"), old.weconq_api_base_url);
  global.wx.getStorageSync = () => {
    throw new Error("read failure");
  };
  assert.equal(store.readAccessToken(), "");
  assert.equal(store.readPrincipalId(), "");
});

test("fixed origin supports product consent keys and defers all I/O until use", (t) => {
  const data = fixture(t, { consent_api: old.weconq_api_base_url, consent_token: "old" });
  let reads = 0;
  const read = global.wx.getStorageSync;
  global.wx.getStorageSync = (key) => {
    reads += 1;
    return read(key);
  };
  const store = createSessionStore({
    fixedApiBaseUrl: origin,
    apiBaseUrlKey: "consent_api",
    accessTokenKey: "consent_token",
  });
  assert.equal(reads, 0);
  assert.equal(store.readAccessToken(), "");
  assert.equal(data.get("consent_api"), origin);
  assert.equal(data.get("consent_token"), "");
});

test("silently dropped writes cannot bind the origin around old credentials", (t) => {
  const data = fixture(t, old);
  global.wx.setStorageSync = () => {};
  const store = createSessionStore({ fixedApiBaseUrl: origin });
  assert.equal(store.readAccessToken(), "");
  assert.equal(data.get("weconq_api_base_url"), old.weconq_api_base_url);
  assert.throws(() => store.setAccessToken("new-token"), /bind API origin/);
});
