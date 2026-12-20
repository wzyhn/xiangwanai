const test = require("node:test");
const assert = require("node:assert/strict");
const { createClient } = require("./client");
const { createDefaultClient } = require("./default-client");
const { createSessionStore } = require("../../mp-auth-session");
const { createWeconqAuthRuntime } = require("../../mp-weconq-auth-runtime");

const settle = (promise) =>
  promise.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
const tick = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
function transport(t) {
  const saved = global.wx;
  const requests = [];
  const storage = new Map();
  global.wx = {
    request: (options) => requests.push(options),
    getStorageSync: (key) => storage.get(key) || "",
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: (key) => storage.delete(key),
  };
  t.after(() => {
    if (saved === undefined) delete global.wx;
    else global.wx = saved;
  });
  return requests;
}
function respond(request, kind = "success") {
  if (kind === "network") return request.fail({ errMsg: "synthetic network failure" });
  request.success({
    statusCode: kind === "auth" ? 401 : 200,
    data: kind === "auth" ? { code: 10002 } : { code: 0, data: { private: "A" } },
    header: { "X-Request-ID": "synthetic-old-response" },
  });
}
function assertChanged(result) {
  assert.equal(result.error?.code, "session_changed");
  assert.equal(result.error.sessionChanged, true);
  assert.equal(result.error.silentOnError, true);
  assert.equal(result.error.body, undefined);
  assert.equal(result.error.data, undefined);
}

for (const authMode of ["required", "optional"]) {
  for (const transition of ["logout", "switch", "origin", "same-token-new-generation"]) {
    for (const response of ["success", "auth", "network"]) {
      test(`${authMode} ${response} discards the old request after ${transition}`, async (t) => {
        const requests = transport(t);
        let token = "synthetic-A";
        let principalId = "A";
        let generation = 0;
        let baseUrl = "https://old.example.test";
        let authCalls = 0;
        let metaCalls = 0;
        const request = createClient({
          baseUrl: () => baseUrl,
          token: () => token,
          sessionContext: () => ({ principalId, generation }),
          onAuthRequired: () => {
            authCalls++;
            return false;
          },
          onResponseMeta: () => {
            metaCalls++;
          },
        });
        const result = settle(request({ url: "/private", authMode }));
        if (transition === "logout") {
          token = "";
          principalId = "";
        }
        if (transition === "switch") {
          token = "synthetic-B";
          principalId = "B";
        }
        if (transition === "origin") baseUrl = "https://new.example.test";
        if (transition === "same-token-new-generation") generation++;
        respond(requests[0], response);
        assertChanged(await result);
        assert.equal(requests.length, 1);
        assert.equal(authCalls, 0);
        assert.equal(metaCalls, 0);
      });
    }
  }
}

for (const change of ["principal", "origin", "missing-principal"]) {
  test(`auth recovery cannot replay an old command after changing ${change}`, async (t) => {
    const requests = transport(t);
    const recovery = deferred();
    let token = "synthetic-A";
    let principalId = change === "missing-principal" ? "" : "A";
    let baseUrl = "https://old.example.test";
    const request = createClient({
      baseUrl: () => baseUrl,
      token: () => token,
      sessionContext: () => ({ principalId }),
      onAuthRequired: () => recovery.promise,
    });
    const result = settle(request({ url: "/command", method: "POST", data: { owner: "A" } }));
    respond(requests[0], "auth");
    await tick();
    token = "synthetic-new";
    if (change === "principal") principalId = "B";
    if (change === "origin") baseUrl = "https://new.example.test";
    recovery.resolve(true);
    await tick();
    if (requests[1]) respond(requests[1]);
    assertChanged(await result);
    assert.equal(requests.length, 1);
  });
}

test("a session change between response and auth microtask cannot clear the new session", async (t) => {
  const requests = transport(t);
  let token = "synthetic-A";
  let authCalls = 0;
  const request = createClient({
    baseUrl: "https://api.example.test",
    token: () => token,
    onAuthRequired: () => {
      authCalls++;
      return false;
    },
  });
  const result = settle(request({ url: "/command" }));
  respond(requests[0], "auth");
  token = "synthetic-B";
  assertChanged(await result);
  assert.equal(authCalls, 0);
});

for (const initialPrincipal of ["A", ""]) {
  test(`same-principal refresh or first login (${initialPrincipal || "anonymous"}) retries once`, async (t) => {
    const requests = transport(t);
    let token = initialPrincipal ? "synthetic-old" : "";
    let principalId = initialPrincipal;
    let generation = 0;
    const request = createClient({
      baseUrl: "https://api.example.test",
      token: () => token,
      sessionContext: () => ({ principalId, generation }),
      onAuthRequired: () => {
        token = "synthetic-new";
        principalId = "A";
        generation++;
        return true;
      },
    });
    const key = "11111111-1111-4111-8111-111111111111";
    const result = request({ url: "/command", method: "POST", header: { "Idempotency-Key": key } });
    respond(requests[0], "auth");
    await tick();
    assert.equal(requests.length, 2);
    assert.equal(requests[1].header.Authorization, "Bearer synthetic-new");
    assert.equal(requests[1].header["Idempotency-Key"], key);
    respond(requests[1]);
    assert.deepEqual(await result, { private: "A" });
  });
}

for (const mode of ["explicit", "none"]) {
  test(`${mode} requests keep their independent credential contract`, async (t) => {
    const requests = transport(t);
    const request = createClient({
      baseUrl: "https://api.example.test",
      token() {
        assert.fail("must not read ambient token");
      },
      sessionContext() {
        assert.fail("must not read ambient context");
      },
    });
    const result = request({
      url: "/probe",
      authMode: mode === "none" ? "none" : "optional",
      token: "synthetic-explicit",
    });
    respond(requests[0]);
    assert.deepEqual(await result, { private: "A" });
    assert.equal(
      requests[0].header.Authorization,
      mode === "none" ? undefined : "Bearer synthetic-explicit",
    );
  });
}

test("default client reads the actual runtime generation and suppresses stale error UI", async (t) => {
  const requests = transport(t);
  const store = createSessionStore({ fixedApiBaseUrl: "https://api.example.test" });
  const session = { token: "synthetic-A", principalId: "A", expiresAt: "2099-01-01T00:00:00Z" };
  store.setAuthSession(session);
  const app = { globalData: {} };
  const runtime = createWeconqAuthRuntime({ activate: false, app, sessionStore: store });
  let errors = 0;
  const client = createDefaultClient({
    getApp: () => app,
    onError: () => {
      errors++;
    },
    onAuthRequired: false,
  });
  const result = settle(client.request({ url: "/private" }));
  runtime.logout();
  store.setAuthSession(session);
  runtime.syncAppGlobalData();
  respond(requests[0]);
  assertChanged(await result);
  assert.equal(errors, 0);
  assert.equal(store.readPrincipalId(), "A");
});

for (const boundary of ["classifier", "response-meta", "unreadable-session"]) {
  test(`${boundary} cannot continue after invalidating the dispatch session`, async (t) => {
    const requests = transport(t);
    let token = "synthetic-A";
    let readable = true;
    let authCalls = 0;
    const request = createClient({
      baseUrl: "https://api.example.test",
      token() {
        if (!readable) throw new Error("synthetic private storage error");
        return token;
      },
      isAuthRequiredError() {
        token = "synthetic-B";
        return true;
      },
      onAuthRequired() {
        authCalls++;
        return false;
      },
      onResponseMeta() {
        if (boundary === "response-meta") token = "synthetic-B";
      },
    });
    const result = settle(request({ url: "/command" }));
    if (boundary === "unreadable-session") readable = false;
    assert.doesNotThrow(() => respond(requests[0], boundary === "classifier" ? "auth" : "success"));
    assertChanged(await result);
    assert.equal(authCalls, 0);
  });
}

for (const principalAfterRecovery of ["A", "B"]) {
  test(`default client checks actual recovered principal ${principalAfterRecovery}`, async (t) => {
    const requests = transport(t);
    const store = createSessionStore({ fixedApiBaseUrl: "https://api.example.test" });
    store.setAuthSession({
      token: "synthetic-A",
      principalId: "A",
      expiresAt: "2099-01-01T00:00:00Z",
    });
    const app = { globalData: {} };
    const runtime = createWeconqAuthRuntime({
      activate: false,
      app,
      sessionStore: store,
      allowDevLogin: true,
      client: {
        devLogin: async () => ({
          token: "synthetic-fresh",
          principalId: principalAfterRecovery,
          expiresAt: "2099-01-01T00:00:00Z",
          profile: { id: principalAfterRecovery },
        }),
      },
    });
    const client = createDefaultClient({
      getApp: () => app,
      onError: false,
      onAuthRequired: async () => {
        runtime.clearAuthSession("server-auth-rejected");
        await runtime.devLogin();
        return true;
      },
    });
    const result = settle(client.request({ url: "/command", method: "POST" }));
    respond(requests[0], "auth");
    await tick();
    if (requests[1]) respond(requests[1]);
    if (principalAfterRecovery === "B") {
      assertChanged(await result);
      assert.equal(requests.length, 1);
    } else {
      assert.deepEqual((await result).value, { private: "A" });
      assert.equal(requests.length, 2);
    }
    assert.equal(store.readPrincipalId(), principalAfterRecovery);
  });
}

test("an affirmative recovery without credentials cannot replay an authenticated command", async (t) => {
  const requests = transport(t);
  let token = "synthetic-A";
  const request = createClient({
    baseUrl: "https://api.example.test",
    token: () => token,
    onAuthRequired: () => {
      token = "";
      return true;
    },
  });
  const result = settle(request({ url: "/command", method: "POST" }));
  respond(requests[0], "auth");
  await tick();
  if (requests[1]) respond(requests[1]);
  assertChanged(await result);
  assert.equal(requests.length, 1);
});
