"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { request, uploadFile } = require("./http");
const tick = () => new Promise((resolve) => setImmediate(resolve));

for (const kind of ["request", "upload"]) {
  for (const transition of [
    "late-success",
    "late-401",
    "recovery-switch",
    "origin",
    "same-token-generation",
  ]) {
    test(`${kind} cannot continue the previous account's work after ${transition}`, async (t) => {
      const savedWx = global.wx;
      const savedGetApp = global.getApp;
      t.after(() => {
        if (savedWx === undefined) delete global.wx;
        else global.wx = savedWx;
        if (savedGetApp === undefined) delete global.getApp;
        else global.getApp = savedGetApp;
      });
      let generation = 0;
      let recoveries = 0;
      const app = {
        globalData: {
          apiBaseUrl: "https://xiangwan.example.test",
          accessToken: "synthetic-A",
          principalId: "A",
        },
        weconqAuth: { getSessionGeneration: () => generation },
        resetRejectedSession() {
          generation++;
          this.globalData.accessToken = "";
          this.globalData.principalId = "";
        },
        async ensureAuthenticated() {
          recoveries++;
          this.globalData.accessToken = "synthetic-B";
          this.globalData.principalId = "B";
        },
      };
      global.getApp = () => app;
      const calls = [];
      global.wx = {
        request: (options) => calls.push(options),
        uploadFile: (options) => calls.push(options),
      };
      function respond(call, auth) {
        const data = auth ? { code: 10002 } : { code: 0, data: { private: "A" } };
        call.success({
          statusCode: auth ? 401 : 200,
          data: kind === "upload" ? JSON.stringify(data) : data,
        });
      }
      const pending = (
        kind === "request"
          ? request({ url: "/private", method: "POST", data: { owner: "A" } })
          : uploadFile({ url: "/avatar", filePath: "wxfile://synthetic-A.png" })
      ).then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
      if (transition.startsWith("late-")) {
        app.globalData.accessToken = "synthetic-B";
        app.globalData.principalId = "B";
      }
      if (transition === "origin") app.globalData.apiBaseUrl = "https://other.example.test";
      if (transition === "same-token-generation") generation++;
      respond(calls[0], transition === "late-401" || transition === "recovery-switch");
      await tick();
      if (calls[1]) respond(calls[1], false);
      const result = await pending;
      assert.equal(result.error?.sessionChanged, true);
      assert.equal(calls.length, 1);
      assert.equal(recoveries, transition === "recovery-switch" ? 1 : 0);
      if (transition !== "origin" && transition !== "same-token-generation")
        assert.equal(app.globalData.principalId, "B");
    });
  }
}
