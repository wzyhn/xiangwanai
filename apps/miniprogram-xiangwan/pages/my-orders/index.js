"use strict";
const TARGET = "/pages/my-registrations/index";
const REDIRECT_TIMEOUT_MS = 8000;
const STATES = new Set([
  "all",
  "registered",
  "ended",
  "pending_payment",
  "cancelled_any",
  "refund_processing",
  "refunded",
]);

// Old links open the same 我的预约 list; they never fetch a second list.
function createMyOrdersPageDefinition() {
  return {
    data: { errorMessage: "", redirecting: true },
    onLoad(options = {}) {
      const state = options.state === "cancelled" ? "cancelled_any" : options.state;
      this._target = STATES.has(state) ? `${TARGET}?state=${state}` : TARGET;
      this.redirect();
    },
    onUnload() {
      clearTimeout(this._redirectTimer);
      this._redirectTimer = undefined;
    },
    redirect() {
      if (this._redirectTimer !== undefined) return;
      this.setData({ redirecting: true, errorMessage: "" });
      const fail = () => {
        if (this._redirectTimer !== attempt) return;
        clearTimeout(attempt);
        this._redirectTimer = undefined;
        this.setData({ redirecting: false, errorMessage: "页面跳转失败，请重试" });
      };
      const attempt = setTimeout(fail, REDIRECT_TIMEOUT_MS);
      this._redirectTimer = attempt;
      try {
        wx.redirectTo({ url: this._target || TARGET, fail });
      } catch (_error) {
        fail();
      }
    },
  };
}
if (typeof Page === "function") Page(createMyOrdersPageDefinition());
module.exports = { createMyOrdersPageDefinition };
