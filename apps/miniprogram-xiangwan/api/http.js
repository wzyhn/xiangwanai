"use strict";

const { createClient, createRequestError, generateIdempotencyKey } = require("mp-http");

function resolveApp() {
  if (typeof getApp !== "function") return null;
  try {
    return getApp();
  } catch (_error) {
    return null;
  }
}

function readGlobalData(key) {
  const app = resolveApp();
  return String((app && app.globalData && app.globalData[key]) || "").trim();
}

async function recoverAuthentication() {
  const app = resolveApp();
  if (!app || typeof app.ensureAuthenticated !== "function") return false;
  if (typeof app.resetRejectedSession === "function") {
    app.resetRejectedSession();
  }
  // A rejected background read may renew authentication, but must never
  // navigate away or wait for user input. Explicit login / registration
  // entry points own contact collection after authentication is complete.
  await app.ensureAuthenticated({ collectContact: false });
  return true;
}

function clientOptions() {
  return {
    baseUrl: () => readGlobalData("apiBaseUrl"),
    token: () => readGlobalData("accessToken"),
    sessionContext() {
      const app = resolveApp();
      const runtime = app && app.weconqAuth;
      return {
        principalId: readGlobalData("principalId"),
        generation:
          runtime && typeof runtime.getSessionGeneration === "function"
            ? runtime.getSessionGeneration()
            : 0,
      };
    },
    onAuthRequired: recoverAuthentication,
  };
}

const request = createClient(clientOptions());

// multipart 上传走 wx.uploadFile(request 只发 JSON)。鉴权与 request 一致
// (Bearer globalData.accessToken);响应按同一套 code/data 信封解析,失败
// reject 与 mp-http 相同的 createRequestError 风格(statusCode/code)。
function uploadFile(options = {}) {
  const url = String(options.url || "").trim();
  const filePath = String(options.filePath || "").trim();
  if (!url || !filePath) {
    return Promise.reject(createRequestError("invalid upload request", { code: 10001 }));
  }
  // Reuse the request engine's session ownership, envelope and single retry.
  // wx.uploadFile differs only in transport and its string response body.
  const upload = createClient({
    ...clientOptions(),
    transport(requestOptions) {
      const header = { ...requestOptions.header };
      if (!Object.prototype.hasOwnProperty.call(options.header || {}, "Content-Type")) {
        delete header["Content-Type"];
      }
      wx.uploadFile({
        url: requestOptions.url,
        filePath,
        name: String(options.name || "file"),
        header,
        timeout: requestOptions.timeout,
        success(response) {
          let body = null;
          try {
            body = JSON.parse(String((response && response.data) || ""));
          } catch (_error) {}
          requestOptions.success({ ...response, data: body });
        },
        fail: requestOptions.fail,
      });
    },
  });
  return upload({ ...options, url, method: "POST" });
}

module.exports = {
  generateIdempotencyKey,
  recoverAuthentication,
  request,
  uploadFile,
};
