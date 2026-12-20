"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { request, uploadFile } = require("./http");
const { createXiangwanAppDefinition } = require("../app");

test("expired-request recovery renews login without opening the contact form", async (t) => {
  const app = createXiangwanAppDefinition();
  app.globalData = {
    ...app.globalData,
    apiBaseUrl: "https://api.xiangwanai.cn",
    accessToken: "expired-token",
    principalId: "same-principal",
  };
  app.runtimeReady = Promise.resolve();
  app.refreshXiangwanProfile = async () => null;
  let contactForms = 0;
  app.ensureContactSetup = async () => {
    contactForms++;
    throw new Error("A background retry must not require contact input");
  };
  app.weconqAuth = {
    clearAuthSession() {
      app.globalData.accessToken = "";
      app.globalData.principalId = "";
    },
    async ensureSession() {
      app.globalData.accessToken = "fresh-token";
      app.globalData.principalId = "same-principal";
      return { principalId: "same-principal" };
    },
  };
  const tokens = [];
  global.getApp = () => app;
  global.wx = {
    request(options) {
      tokens.push(options.header.Authorization);
      options.success(
        tokens.length === 1
          ? { statusCode: 401, data: { code: 10002 } }
          : { statusCode: 200, data: { code: 0, data: { items: [] } } },
      );
    },
  };
  t.after(() => {
    delete global.getApp;
    delete global.wx;
  });
  assert.deepEqual(await request({ url: "/api/v1/xiangwan/me/registrations" }), { items: [] });
  assert.deepEqual(tokens, ["Bearer expired-token", "Bearer fresh-token"]);
  assert.equal(contactForms, 0);
});

test("bodyless profile reads clear the shared JSON content type default", async (t) => {
  const calls = [];
  global.getApp = () => ({
    globalData: {
      apiBaseUrl: "https://api.xiangwanai.cn",
      accessToken: "profile-token",
    },
  });
  global.wx = {
    request(options) {
      calls.push(options);
      options.success({
        statusCode: 200,
        data: { code: 0, data: { nickname: "小林" } },
      });
    },
  };
  t.after(() => {
    delete global.getApp;
    delete global.wx;
  });

  const profile = await request({
    url: "/api/v1/xiangwan/me/profile",
    header: { "Content-Type": "" },
  });

  assert.deepEqual(profile, { nickname: "小林" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].header["Content-Type"], "");
  assert.equal(calls[0].header.Authorization, "Bearer profile-token");
  assert.equal(calls[0].data, undefined);
  assert.match(calls[0].header["X-Request-ID"], /^fe-/);
});

test("uploadFile recovers authentication once and retries with the refreshed token", async (t) => {
  const headers = [];
  const app = {
    globalData: {
      apiBaseUrl: "https://api.xiangwanai.cn",
      accessToken: "expired-token",
      principalId: "same-principal",
    },
    resetRejectedSession() {
      this.globalData.accessToken = "";
      this.globalData.principalId = "";
    },
    async ensureAuthenticated() {
      this.globalData.accessToken = "fresh-token";
      this.globalData.principalId = "same-principal";
    },
  };
  global.getApp = () => app;
  global.wx = {
    uploadFile(options) {
      headers.push(options.header);
      if (headers.length === 1) {
        options.success({
          statusCode: 401,
          data: JSON.stringify({ code: 10002, message: "authentication required" }),
        });
        return;
      }
      options.success({ statusCode: 200, data: JSON.stringify({ code: 0, data: { ok: true } }) });
    },
  };
  t.after(() => {
    delete global.getApp;
    delete global.wx;
  });

  const result = await uploadFile({
    url: "/api/v1/xiangwan/me/avatar",
    filePath: "wxfile://tmp/avatar.png",
    name: "avatar",
  });

  assert.deepEqual(result, { ok: true });
  assert.deepEqual(
    headers.map((header) => header.Authorization),
    ["Bearer expired-token", "Bearer fresh-token"],
  );
  for (const header of headers) {
    assert.equal(
      header["Content-Type"],
      undefined,
      "wx.uploadFile must choose its multipart boundary",
    );
    assert.match(header["X-Request-ID"], /^fe-/);
  }
});
