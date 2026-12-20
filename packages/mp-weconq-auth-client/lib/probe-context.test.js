const test = require("node:test");
const assert = require("node:assert/strict");
const { createWeconqAuthClient } = require("./client");
const { createSessionStore } = require("../../mp-auth-session");
const { createWeconqAuthRuntime } = require("../../mp-weconq-auth-runtime");
const { createClient } = require("../../mp-http");
const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = (promise) =>
  promise.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
const payload = {
  token: "synthetic-A",
  appId: "synthetic-app",
  code: "synthetic-code",
  providerId: "synthetic-dev",
};
function respond(request, outcome = "success") {
  if (outcome === "network") return request.fail({ errMsg: "synthetic old network details" });
  const statusCode = outcome === "404" ? 404 : 200;
  request.success({
    statusCode,
    data: {
      code: statusCode === 404 ? 10004 : 0,
      data: {
        token: "synthetic-A",
        id: "A",
        principal_id: "A",
        profile: { id: "A" },
      },
      message: "synthetic old response",
    },
  });
}

for (const method of ["loginWithWeChat", "devLogin", "getCurrentProfile", "verifySession"]) {
  for (const transition of ["origin", "generation"]) {
    for (const outcome of ["404", "success", "network"]) {
      test(`${method} stops ${outcome} after ${transition} changes before probing again`, async () => {
        let base = "https://a.example.test",
          generation = 0;
        const calls = [];
        const client = createWeconqAuthClient({
          baseUrl: () => base,
          sessionContext: () => ({ generation }),
          token() {
            assert.fail("anonymous and explicit requests must not read ambient credentials");
          },
          wx: {
            request(options) {
              calls.push(options);
            },
          },
        });
        const pending = settle(client[method](payload));
        if (transition === "origin") base = "https://b.example.test";
        else generation++;
        respond(calls[0], outcome);
        await tick();
        for (let index = 1; index < calls.length; index++) respond(calls[index]);
        const result = await pending;
        assert.equal(result.error?.sessionChanged, true);
        assert.equal(result.error?.body, undefined);
        assert.equal(result.error?.data, undefined);
        assert.equal(calls.length, 1);
      });
    }
  }
}

test("auth route preference belongs to its original API deployment", async () => {
  let base = "https://a.example.test";
  const urls = [];
  const client = createWeconqAuthClient({
    baseUrl: () => base,
    wx: {
      request(options) {
        urls.push(options.url);
        respond(
          options,
          options.url === "https://a.example.test/api/v1/auth/me" ? "404" : "success",
        );
      },
    },
  });
  await client.getCurrentProfile(payload);
  base = "https://b.example.test";
  await client.getCurrentProfile(payload);
  base = "https://a.example.test";
  await client.getCurrentProfile(payload);
  assert.deepEqual(urls, [
    "https://a.example.test/api/v1/auth/me",
    "https://a.example.test/api/auth/me",
    "https://b.example.test/api/v1/auth/me",
    "https://a.example.test/api/auth/me",
  ]);
});

test("an implicit profile probe cannot retry with the next account's token", async () => {
  let token = "synthetic-A";
  const calls = [];
  const client = createWeconqAuthClient({
    baseUrl: "https://a.example.test",
    token: () => token,
    wx: {
      request(options) {
        calls.push(options);
      },
    },
  });
  const pending = settle(client.getCurrentProfile());
  token = "synthetic-B";
  respond(calls[0], "404");
  await tick();
  for (let index = 1; index < calls.length; index++) respond(calls[index]);
  assert.equal((await pending).error?.sessionChanged, true);
  assert.equal(calls.length, 1);
});

for (const method of ["refreshProfile", "verifySession", "devLogin"]) {
  test(`actual runtime ${method} cancels SDK fallback before any second request`, async (t) => {
    const previous = global.wx;
    t.after(() => {
      global.wx = previous;
    });
    const values = new Map(),
      calls = [];
    global.wx = {
      getStorageSync: (key) => values.get(key) || "",
      setStorageSync: (key, value) => values.set(key, value),
      removeStorageSync: (key) => values.delete(key),
      request(options) {
        calls.push(options);
      },
    };
    const store = createSessionStore({ defaultApiBaseUrl: "https://a.example.test" });
    const identity = {
      token: "synthetic-A",
      principalId: "A",
      profile: { id: "A" },
      expiresAt: "2099-01-01T00:00:00Z",
    };
    store.setAuthSession(identity);
    const app = { globalData: {} };
    const runtime = createWeconqAuthRuntime({
      activate: false,
      app,
      sessionStore: store,
      allowDevLogin: true,
    });
    const pending = settle(runtime[method]());
    runtime.logout();
    store.setAuthSession(identity);
    runtime.syncAppGlobalData();
    respond(calls[0], "404");
    await tick();
    for (let index = 1; index < calls.length; index++) respond(calls[index]);
    assert.equal((await pending).error?.sessionChanged, true);
    assert.equal(calls.length, 1);
    assert.equal(store.readAccessToken(), "synthetic-A");
  });
}

for (const transport of ["native", "shared"]) {
  test(`${transport} auth cannot cross origin after the 404 was already delivered by transport`, async () => {
    const calls = [];
    let base = "https://a.example.test";
    const options = {
      baseUrl: () => base,
      wx: {
        request(options) {
          calls.push(options);
        },
      },
    };
    if (transport === "shared")
      options.request = createClient({ baseUrl: options.baseUrl, transport: options.wx.request });
    const client = createWeconqAuthClient(options);
    const pending = settle(client.getCurrentProfile(payload));
    respond(calls[0], "404");
    base = "https://b.example.test";
    await tick();
    for (let index = 1; index < calls.length; index++) respond(calls[index]);
    assert.equal((await pending).error?.sessionChanged, true);
    assert.equal(calls.length, 1);
  });
}

test("a stale cached-path rejection cannot probe or destroy the current deployment's preference", async () => {
  const calls = [];
  let base = "https://a.example.test";
  let automatic = true;
  const client = createWeconqAuthClient({
    baseUrl: () => base,
    wx: {
      request(options) {
        calls.push(options);
        if (automatic)
          respond(
            options,
            options.url === "https://a.example.test/api/v1/auth/me" ? "404" : "success",
          );
      },
    },
  });
  await client.getCurrentProfile(payload);
  automatic = false;
  const old = settle(client.getCurrentProfile(payload));
  const oldRequest = calls.at(-1);
  assert.equal(oldRequest.url, "https://a.example.test/api/auth/me");
  base = "https://b.example.test";
  automatic = true;
  await client.getCurrentProfile(payload);
  const count = calls.length;
  respond(oldRequest, "404");
  assert.equal((await old).error?.sessionChanged, true);
  assert.equal(calls.length, count);
  await client.getCurrentProfile(payload);
  assert.equal(calls.length, count + 1);
  assert.equal(calls.at(-1).url, "https://b.example.test/api/v1/auth/me");
});

for (const phase of ["before", "during"]) {
  test(`unreadable auth context ${phase} the call fails closed without host details`, async () => {
    const calls = [];
    let readable = phase !== "before";
    const client = createWeconqAuthClient({
      baseUrl: "https://a.example.test",
      sessionContext() {
        if (!readable) throw new Error("synthetic private context failure");
        return { generation: 1 };
      },
      wx: {
        request(options) {
          calls.push(options);
        },
      },
    });
    const pending = settle(client.getCurrentProfile(payload));
    if (phase === "during") {
      readable = false;
      respond(calls[0]);
    }
    const { error } = await pending;
    assert.equal(error?.sessionChanged, true);
    assert.doesNotMatch(error?.message || "", /private context failure/);
    assert.equal(calls.length, phase === "during" ? 1 : 0);
  });
}
