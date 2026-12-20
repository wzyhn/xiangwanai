"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createWeconqAuthClient } = require("./client");
test("registered product login has one canonical route and sends no ambient bearer", async () => {
  const calls = [];
  const client = createWeconqAuthClient({
    unifiedAccount: true,
    productCode: "wq-classops",
    baseUrl: "https://api.example.invalid",
    token: () => {
      throw new Error("ambient token read");
    },
    request: async (request) => {
      calls.push(request);
      return { token: "fresh" };
    },
  });
  await client.loginWithWeChat({ appId: "shared-development-app", code: "single-use-code" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/auth/wechat/login");
  assert.equal(calls[0].authMode, "none");
  assert.equal(calls[0].data.product_code, "wq-classops");
});
test("account upload uses native multipart with explicit session and a strict envelope", async () => {
  let sent;
  const client = createWeconqAuthClient({
    baseUrl: "https://api.example.invalid",
    wx: {
      request() {},
      uploadFile(request) {
        sent = request;
        request.success({
          statusCode: 200,
          data: JSON.stringify({ code: 0, data: { avatar_review_status: "pending" } }),
        });
      },
    },
  });
  const result = await client.uploadAccountAvatar({
    token: "captured-token",
    filePath: "/temporary/avatar.png",
    data: { request_id: "request", expected_revision: "0" },
  });
  assert.equal(sent.url, "https://api.example.invalid/api/v1/account/avatar");
  assert.equal(sent.header.Authorization, "Bearer captured-token");
  assert.equal(sent.header["Content-Type"], undefined);
  assert.equal(sent.formData.expected_revision, "0");
  assert.equal(result.avatar_review_status, "pending");
});
test("account upload rejects an HTML 200 and does not retry a different endpoint", async () => {
  let calls = 0;
  const client = createWeconqAuthClient({
    baseUrl: "https://api.example.invalid",
    wx: {
      request() {},
      uploadFile(request) {
        ++calls;
        request.success({ statusCode: 200, data: "<html>not an account receipt</html>" });
      },
    },
  });
  await assert.rejects(
    client.uploadAccountAvatar({ token: "token", filePath: "/temporary/avatar.png", data: {} }),
    { invalidResponse: true },
  );
  assert.equal(calls, 1);
});
