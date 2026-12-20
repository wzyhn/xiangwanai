const test = require("node:test");
const assert = require("node:assert/strict");
const { createDefaultClient } = require("./default-client");

test("an explicitly injected fixed session takes precedence over stale app globals", () => {
  const client = createDefaultClient({
    getApp: () => ({
      globalData: { apiBaseUrl: "https://old.example.test", accessToken: "old-token" },
    }),
    sessionStore: {
      fixedApiBaseUrl: "https://unit.example.test",
      readApiBaseUrl: () => "https://unit.example.test",
      readAccessToken: () => "",
    },
    onAuthRequired: false,
    onError: false,
  });
  assert.equal(client.readApiBaseUrl(), "https://unit.example.test");
  assert.equal(client.readAccessToken(), "");
});

test("actual HTTP request honors a fixed live session even when its token is empty", async (t) => {
  const previous = global.wx;
  t.after(() => {
    if (previous === undefined) delete global.wx;
    else global.wx = previous;
  });
  const calls = [];
  global.wx = {
    request(options) {
      calls.push(options);
      options.success({ statusCode: 200, data: { code: 0, data: {} } });
      return { abort() {} };
    },
  };
  let token = "";
  const store = {
    fixedApiBaseUrl: "https://unit.example.test",
    readApiBaseUrl: () => "https://unit.example.test",
    readAccessToken: () => token,
  };
  const client = createDefaultClient({
    getApp: () => ({
      globalData: { apiBaseUrl: "https://old.example.test", accessToken: "old-token" },
      weconqAuth: { sessionStore: store },
    }),
    sessionStore: {
      readApiBaseUrl() {
        throw new Error("legacy read");
      },
      readAccessToken() {
        throw new Error("legacy token read");
      },
    },
    onAuthRequired: false,
    onError: false,
  });
  await client.request({ url: "/api/v1/probe" });
  assert.equal(calls[0].url, "https://unit.example.test/api/v1/probe");
  assert.equal(calls[0].header.Authorization, undefined);
  token = "new-token";
  await client.request({ url: "/api/v1/probe" });
  assert.equal(calls[1].header.Authorization, "Bearer new-token");
});
