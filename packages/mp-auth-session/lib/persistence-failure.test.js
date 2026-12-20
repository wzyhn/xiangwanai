const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { createSessionStore } = require("./session");

const sourcePath = require.resolve("./session");
const source = fs.readFileSync(sourcePath, "utf8");
function freshStore(options) {
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module,
    exports: module.exports,
    require: createRequire(sourcePath),
    wx: global.wx,
  });
  return module.exports.createSessionStore(options);
}
function session(id) {
  return {
    token: `synthetic-${id}`,
    principalId: id,
    expiresAt: id === "A" ? "2099-01-01T00:00:00Z" : "2099-02-01T00:00:00Z",
    openid: `open-${id}`,
    profile: { id, nickname: `private-${id}` },
    productState: { owner: id },
    nextStep: id === "A" ? "complete_profile" : "none",
  };
}
function fixture(t) {
  const previous = global.wx;
  const data = new Map();
  const reads = [];
  global.wx = {
    getStorageSync(key) {
      reads.push(key);
      return data.get(key) || "";
    },
    setStorageSync: (key, value) => data.set(key, value),
    removeStorageSync: (key) => data.delete(key),
  };
  t.after(() => {
    if (previous === undefined) delete global.wx;
    else global.wx = previous;
  });
  const options = { defaultApiBaseUrl: "https://api.example.test" };
  const store = createSessionStore(options);
  store.setAuthSession(session("A"));
  return { store, data, reads, options };
}
function assertEmpty(store) {
  assert.equal(store.readAccessToken(), "");
  assert.equal(store.readPrincipalId(), "");
  assert.equal(store.readOpenId(), "");
  assert.equal(store.readProfile(), null);
  assert.equal(store.readProductState(), null);
  assert.equal(store.readNextStep(), "none");
  assert.equal(store.isAccessTokenValid(), false);
}
function captureError(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
}

for (const mode of ["throw", "ignore"]) {
  test(`logout stays empty in a fresh JS instance when deletion ${mode}s`, (t) => {
    const { store, options } = fixture(t);
    global.wx.removeStorageSync = () => {
      if (mode === "throw") throw new Error("synthetic removal failure");
    };
    store.clearAuthSession();
    assertEmpty(store);
    assertEmpty(freshStore(options));
  });
}

test("logout reports unconfirmed persistence and closes all live stores", (t) => {
  const { store, options } = fixture(t);
  const second = createSessionStore(options);
  global.wx.setStorageSync = () => {
    throw new Error("synthetic disk failure");
  };
  global.wx.removeStorageSync = () => {
    throw new Error("synthetic disk failure");
  };
  const error = captureError(() => store.clearAuthSession());
  assertEmpty(store);
  assertEmpty(second);
  assert.equal(error?.code, "session_storage_unavailable");
  assert.equal(error.durableRevocation, false);
});

test("a durable closed marker prevents revival when one private field cannot be cleaned", (t) => {
  const { store, options, data } = fixture(t);
  const write = global.wx.setStorageSync;
  const remove = global.wx.removeStorageSync;
  global.wx.setStorageSync = (key, value) => {
    if (key === store.profileKey) throw new Error("synthetic profile failure");
    write(key, value);
  };
  global.wx.removeStorageSync = (key) => {
    if (key === store.profileKey) throw new Error("synthetic profile failure");
    remove(key);
  };
  const error = captureError(() => store.clearAuthSession());
  assertEmpty(store);
  assertEmpty(freshStore(options));
  assert.equal(error?.code, "session_storage_unavailable");
  assert.equal(error.durableRevocation, true);
  assert.ok(data.get(store.profileKey), "physical cleanup must not be falsely claimed");
});

for (const field of [
  "accessTokenKey",
  "accessTokenExpiresAtKey",
  "principalIdKey",
  "openIdKey",
  "profileKey",
  "productStateKey",
  "nextStepKey",
]) {
  for (const mode of ["throw", "ignore"]) {
    test(`new authentication stays closed after ${field} write ${mode}s`, (t) => {
      const { store, options } = fixture(t);
      const write = global.wx.setStorageSync;
      global.wx.setStorageSync = (key, value) => {
        if (key === store[field]) {
          if (mode === "throw") throw new Error("synthetic interrupted authentication");
          return;
        }
        write(key, value);
      };
      const error = captureError(() => store.setAuthSession(session("B")));
      assertEmpty(store);
      assertEmpty(freshStore(options));
      assert.equal(error?.code, "session_storage_unavailable");
    });
  }
}

test("legacy sessions remain readable and constructing a store performs no I/O", (t) => {
  const { data, reads, options } = fixture(t);
  // Represent a pre-upgrade store with only the eight historical keys.
  for (const key of data.keys()) if (key.endsWith("_auth_state")) data.delete(key);
  const before = reads.length;
  const store = freshStore(options);
  assert.equal(reads.length, before);
  assert.equal(store.readPrincipalId(), "A");
  assert.equal(store.isAccessTokenValid(), true);
});

test("cold refusal clears a session without reading old identity fields", (t) => {
  const { store, reads } = fixture(t);
  const identityKeys = new Set([
    store.accessTokenKey,
    store.accessTokenExpiresAtKey,
    store.principalIdKey,
    store.openIdKey,
    store.profileKey,
    store.productStateKey,
    store.nextStepKey,
  ]);
  reads.length = 0;
  store.clearAuthSession();
  assert.deepEqual(
    reads.filter((key) => identityKeys.has(key)),
    [],
  );
  assertEmpty(store);
});

test("unknown or unreadable auth state does not expose persisted identity", (t) => {
  const { store, data } = fixture(t);
  const key = `${store.accessTokenKey}_auth_state`;
  data.set(key, "unknown-future-state");
  assertEmpty(store);
  data.delete(key);
  const read = global.wx.getStorageSync;
  global.wx.getStorageSync = (name) => {
    if (name === key) throw new Error("synthetic state read failure");
    return read(name);
  };
  assertEmpty(store);
});

test("authentication can recover after storage heals without inheriting retired private fields", (t) => {
  const { store, options } = fixture(t);
  const write = global.wx.setStorageSync;
  const remove = global.wx.removeStorageSync;
  global.wx.setStorageSync = () => {
    throw new Error("synthetic write outage");
  };
  global.wx.removeStorageSync = () => {
    throw new Error("synthetic remove outage");
  };
  assert.throws(() => store.clearAuthSession(), { code: "session_storage_unavailable" });
  global.wx.setStorageSync = write;
  global.wx.removeStorageSync = remove;
  store.setAuthSession({
    token: "synthetic-B",
    principalId: "B",
    expiresAt: "2099-01-01T00:00:00Z",
  });
  assert.equal(store.readPrincipalId(), "B");
  assert.equal(store.readProfile(), null);
  assert.equal(store.readProductState(), null);
  const restarted = freshStore(options);
  assert.equal(restarted.readPrincipalId(), "B");
  assert.equal(restarted.readProfile(), null);
});

test("losing the final activation write leaves the prepared session closed across restart", (t) => {
  const { store, options } = fixture(t);
  const write = global.wx.setStorageSync;
  global.wx.setStorageSync = (key, value) => {
    if (key === store.authStateKey && value === "v1:active") return;
    write(key, value);
  };
  assert.throws(() => store.setAuthSession(session("B")), { code: "session_storage_unavailable" });
  assertEmpty(store);
  assertEmpty(freshStore(options));
});

test("legacy token setter after logout clears retired profile and expiry before reopening", (t) => {
  const { store, options } = fixture(t);
  store.clearAuthSession();
  assert.equal(store.setAccessToken("synthetic-new-token"), "synthetic-new-token");
  const restarted = freshStore(options);
  assert.equal(restarted.readAccessToken(), "synthetic-new-token");
  assert.equal(restarted.readProfile(), null);
  assert.equal(restarted.readPrincipalId(), "");
  assert.equal(restarted.isAccessTokenValid(), false);
});

test("custom product token namespaces have independent revocation markers", (t) => {
  const { store } = fixture(t);
  const options = {
    apiBaseUrlKey: "isolated_api",
    accessTokenKey: "isolated_token",
    accessTokenExpiresAtKey: "isolated_expiry",
    principalIdKey: "isolated_principal",
    openIdKey: "isolated_open",
    profileKey: "isolated_profile",
    productStateKey: "isolated_product",
    nextStepKey: "isolated_next",
  };
  const isolated = createSessionStore(options);
  isolated.setAuthSession(session("B"));
  store.clearAuthSession();
  assertEmpty(store);
  assert.equal(freshStore(options).readPrincipalId(), "B");
});

test("current partial session updates retain explicitly omitted optional metadata", (t) => {
  const { store } = fixture(t);
  store.setAuthSession({
    token: "synthetic-renewed-A",
    principalId: "A",
    expiresAt: "2099-03-01T00:00:00Z",
  });
  assert.deepEqual(store.readProfile(), session("A").profile);
  assert.deepEqual(store.readProductState(), session("A").productState);
  assert.equal(store.readAccessToken(), "synthetic-renewed-A");
});
