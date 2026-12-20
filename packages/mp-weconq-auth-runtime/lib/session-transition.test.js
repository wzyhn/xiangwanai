const test = require("node:test");
const assert = require("node:assert/strict");
const { createSessionStore } = require("../../mp-auth-session");
const { createWeconqAuthRuntime } = require("./runtime");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function payload(id) {
  return {
    token: `token-${id}`,
    expiresAt: "2099-01-01T00:00:00Z",
    principalId: id,
    openid: `openid-${id}`,
    profile: { id, nickname: `private-${id}` },
    productState: { member: id },
    nextStep: "complete_profile",
  };
}

function fixture(t, client, options = {}) {
  const previousWx = global.wx;
  const storage = new Map();
  global.wx = {
    getStorageSync: (key) => storage.get(key) || "",
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: (key) => storage.delete(key),
  };
  t.after(() => {
    if (previousWx === undefined) delete global.wx;
    else global.wx = previousWx;
  });
  const store = createSessionStore({ defaultApiBaseUrl: "https://session.example.test" });
  store.setAuthSession(payload("A"));
  const app = { globalData: {} };
  const changes = [];
  const runtime = createWeconqAuthRuntime({
    activate: false,
    allowDevLogin: true,
    appId: "wx-synthetic",
    app,
    sessionStore: store,
    client,
    onSessionChange: (session, meta) => changes.push({ session, reason: meta.reason }),
    ...options,
  });
  return { runtime, store, app, changes };
}

const settle = (promise) =>
  promise.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
function assertChanged(result) {
  assert.equal(result.error?.code, "session_changed");
  assert.equal(result.error?.sessionChanged, true);
}

test("logout persistence failure still removes identity from app globals and subscribers", async (t) => {
  const { runtime, app, changes } = fixture(t, {});
  global.wx.setStorageSync = () => {
    throw new Error("synthetic persistence outage");
  };
  global.wx.removeStorageSync = () => {
    throw new Error("synthetic persistence outage");
  };
  assert.throws(() => runtime.logout(), { code: "session_storage_unavailable" });
  assert.equal(app.globalData.accessToken, "");
  assert.equal(app.globalData.profile, null);
  assert.equal(changes.at(-1).session.isAuthenticated, false);
});

test("interrupted login persistence clears the app projection instead of leaving the previous account", async (t) => {
  const { runtime, store, app, changes } = fixture(t, { devLogin: async () => payload("B") });
  const write = global.wx.setStorageSync;
  global.wx.setStorageSync = (key, value) => {
    if (key === store.profileKey) throw new Error("synthetic profile write outage");
    write(key, value);
  };
  const result = await settle(runtime.devLogin());
  assert.equal(result.error?.code, "session_storage_unavailable");
  assert.equal(app.globalData.accessToken, "");
  assert.equal(app.globalData.profile, null);
  assert.equal(changes.at(-1).session.isAuthenticated, false);
});

for (const method of ["refreshProfile", "verifySession"]) {
  for (const response of ["success", 401, 404]) {
    for (const transition of ["logout", "new-account", "host-replacement"]) {
      test(`${method} ${response} cannot change the session after ${transition}`, async (t) => {
        const pending = deferred();
        const { runtime, store, app, changes } = fixture(t, {
          getCurrentProfile: () => pending.promise,
          verifySession: () => pending.promise,
        });
        const request = settle(runtime[method]());
        if (transition !== "host-replacement") runtime.logout();
        if (transition !== "logout") {
          store.setAuthSession(payload("B"));
          runtime.syncAppGlobalData();
        }
        const expected = runtime.getSession();
        const changeCount = changes.length;
        if (response === "success") {
          pending.resolve(method === "refreshProfile" ? payload("A").profile : payload("A"));
        } else {
          pending.reject(Object.assign(new Error("old request failed"), { statusCode: response }));
        }
        const result = await request;
        assert.deepEqual(runtime.getSession(), expected);
        assert.equal(app.globalData.principalId, expected.principalId);
        assert.equal(
          changes.length,
          changeCount,
          "stale results must not notify current consumers",
        );
        assertChanged(result);
      });
    }
  }
}

test("logout invalidates a read even when a later session has identical credentials", async (t) => {
  const pending = deferred();
  const { runtime, store } = fixture(t, { getCurrentProfile: () => pending.promise });
  const request = settle(runtime.refreshProfile());
  runtime.logout();
  store.setAuthSession(payload("A"));
  pending.resolve({ id: "A", nickname: "late former session" });
  assertChanged(await request);
  assert.equal(store.readProfile().nickname, "private-A");
});

test("logout before wx.login completes prevents a subsequent authentication request", async (t) => {
  let wxRequest;
  let calls = 0;
  const { runtime } = fixture(
    t,
    {
      loginWithWeChat: async () => {
        calls++;
        return payload("A");
      },
    },
    {
      wx: {
        login: (request) => {
          wxRequest = request;
        },
      },
    },
  );
  const login = settle(runtime.login());
  runtime.logout();
  wxRequest.success({ code: "stale-single-use-code" });
  assertChanged(await login);
  assert.equal(calls, 0);
  assert.equal(runtime.getSession().accessToken, "");
});

test("an old retryable WeChat response cannot obtain another code after logout", async (t) => {
  const pending = deferred();
  let codes = 0;
  let calls = 0;
  const { runtime } = fixture(
    t,
    {
      loginWithWeChat: () => {
        calls++;
        return pending.promise;
      },
    },
    {
      wx: {
        login: ({ success }) => {
          codes++;
          success({ code: `code-${codes}` });
        },
      },
    },
  );
  const login = settle(runtime.login());
  await Promise.resolve();
  assert.equal(calls, 1);
  runtime.logout();
  pending.reject(Object.assign(new Error("old unavailable response"), { statusCode: 500 }));
  assertChanged(await login);
  assert.equal(codes, 1);
  assert.equal(calls, 1);
});

test("a replacement login owns its flight while an older login finishes", async (t) => {
  const first = deferred();
  const second = deferred();
  let calls = 0;
  const { runtime } = fixture(t, {
    devLogin: () => (++calls === 1 ? first.promise : second.promise),
  });
  const old = settle(runtime.devLogin());
  runtime.logout();
  const current = settle(runtime.devLogin());
  first.resolve(payload("A"));
  const oldResult = await old;
  const joined = settle(runtime.devLogin());
  second.resolve(payload("B"));
  const [currentResult, joinedResult] = await Promise.all([current, joined]);
  assertChanged(oldResult);
  assert.equal(calls, 2, "a stale finalizer must not remove the current login flight");
  assert.equal(currentResult.value.principalId, "B");
  assert.equal(joinedResult.value.principalId, "B");
  assert.equal(runtime.getSession().principalId, "B");
});

test("a new login never inherits an old account's optional profile or product state", async (t) => {
  const { runtime, changes } = fixture(t, {
    devLogin: async () => ({
      token: "token-B",
      principalId: "B",
      expiresAt: "2099-01-01T00:00:00Z",
    }),
    getCurrentProfile: async () => {
      throw Object.assign(new Error("unavailable"), { statusCode: 503 });
    },
  });
  const session = await runtime.devLogin();
  assert.equal(session.principalId, "B");
  for (const snapshot of [session, ...changes.map((change) => change.session)]) {
    assert.equal(snapshot.profile, null);
    assert.equal(snapshot.productState, null);
    assert.equal(snapshot.openId, "");
    assert.equal(snapshot.nextStep, "none");
  }
});

test("a logout during post-login profile loading is not swallowed as a network fallback", async (t) => {
  const profile = deferred();
  const started = deferred();
  const { runtime } = fixture(t, {
    devLogin: async () => ({ token: "token-B", principalId: "B" }),
    getCurrentProfile: () => {
      started.resolve();
      return profile.promise;
    },
  });
  const login = settle(runtime.devLogin());
  await started.promise;
  runtime.logout();
  profile.resolve(payload("B").profile);
  assertChanged(await login);
  assert.equal(runtime.getSession().principalId, "");
  assert.equal(runtime.getSession().profile, null);
});

test("ensureSession cannot authorize an obsolete action as another account", async (t) => {
  const pending = deferred();
  const { runtime, store } = fixture(t, { verifySession: () => pending.promise });
  const restore = settle(runtime.ensureSession({ verify: true }));
  runtime.logout();
  store.setAuthSession(payload("B"));
  pending.resolve(payload("A"));
  assertChanged(await restore);
  assert.equal(store.readPrincipalId(), "B");
});

for (const method of ["verify", "refreshProfile"]) {
  test(`background hydrate ${method} observes the current session after an obsolete result`, async (t) => {
    const pending = deferred();
    const { runtime, store, app, changes } = fixture(t, {
      verifySession: () => pending.promise,
      getCurrentProfile: () => pending.promise,
    });
    const hydration = runtime.hydrate({ [method]: true });
    runtime.logout();
    store.setAuthSession(payload("B"));
    runtime.syncAppGlobalData();
    const expected = runtime.getSession();
    const changeCount = changes.length;
    pending.resolve(method === "verify" ? payload("A") : payload("A").profile);
    assert.deepEqual(await hydration, expected);
    assert.equal(app.globalData.principalId, "B");
    assert.equal(changes.length, changeCount);
  });
}

test("simultaneous current login callers share one successful authentication", async (t) => {
  const pending = deferred();
  let calls = 0;
  const { runtime } = fixture(t, {
    devLogin: () => {
      calls++;
      return pending.promise;
    },
  });
  const first = runtime.devLogin();
  const second = runtime.devLogin();
  pending.resolve(payload("B"));
  const sessions = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.ok(sessions.every((session) => session.principalId === "B"));
});

test("an obsolete failed dev login is reported as a session change", async (t) => {
  const pending = deferred();
  const { runtime } = fixture(t, { devLogin: () => pending.promise });
  const login = settle(runtime.devLogin());
  runtime.logout();
  pending.reject(Object.assign(new Error("old credentials failed"), { statusCode: 401 }));
  assertChanged(await login);
});

test("an obsolete wx.login failure is reported as a session change", async (t) => {
  let request;
  const { runtime } = fixture(
    t,
    {},
    {
      wx: {
        login: (value) => {
          request = value;
        },
      },
    },
  );
  const login = settle(runtime.login());
  runtime.logout();
  request.fail({ errMsg: "old wx login failed" });
  assertChanged(await login);
});

test("an older verification cannot cancel a new authentication that has not finished", async (t) => {
  const verify = deferred();
  const login = deferred();
  const { runtime } = fixture(t, {
    verifySession: () => verify.promise,
    devLogin: () => login.promise,
  });
  const old = settle(runtime.verifySession());
  const current = settle(runtime.devLogin());
  verify.reject(Object.assign(new Error("previous credentials expired"), { statusCode: 401 }));
  const oldResult = await old;
  login.resolve(payload("B"));
  const result = await current;
  assertChanged(oldResult);
  assert.equal(result.value.principalId, "B");
});

test("changing the request destination invalidates an old profile response", async (t) => {
  const pending = deferred();
  let origin = "https://first.example.test";
  const { runtime } = fixture(
    t,
    { getCurrentProfile: () => pending.promise },
    { baseUrl: () => origin },
  );
  const request = settle(runtime.refreshProfile());
  origin = "https://second.example.test";
  pending.resolve({ id: "A", nickname: "previous destination" });
  assertChanged(await request);
  assert.equal(runtime.getSession().profile.nickname, "private-A");
});

test("current verification preserves omitted optional state and network failures preserve the session", async (t) => {
  const { runtime } = fixture(t, {
    verifySession: async () => ({ token: "refreshed-A", expiresAt: "2099-02-01T00:00:00Z" }),
    getCurrentProfile: async () => {
      throw Object.assign(new Error("temporary outage"), { statusCode: 503 });
    },
  });
  const verified = await runtime.verifySession();
  assert.equal(verified.accessToken, "refreshed-A");
  assert.equal(verified.principalId, "A");
  assert.deepEqual(verified.profile, payload("A").profile);
  assert.deepEqual(verified.productState, payload("A").productState);
  assert.deepEqual(await runtime.hydrate({ refreshProfile: true }), verified);
});
