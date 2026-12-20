"use strict";
const { xiangwanApi } = require("../../services/xiangwan-api");
const { generateIdempotencyKey } = require("../../api/http");
const { getUserMessage } = require("../../utils/errors");
const { readOwner, sameOwner } = require("../../utils/owned-list");
function app() {
  try {
    return typeof getApp === "function" ? getApp() : null;
  } catch (_error) {
    return null;
  }
}
function createPeopleBindingPageDefinition(api = xiangwanApi, makeKey = generateIdempotencyKey) {
  return {
    data: {
      code: "",
      preview: null,
      consent: false,
      loading: false,
      submitting: false,
      errorMessage: "",
      notice: "",
      pending: false,
    },
    onLoad() {
      this._active = true;
      this._request = 0;
    },
    onShow() {
      this._active = true;
      this.discardChangedOwner(app());
    },
    onHide() {
      this._active = false;
      this.clearInvitation("", this.data.notice);
    },
    onUnload() {
      this._active = false;
      this.clearInvitation();
    },
    clearInvitation(errorMessage = "", notice = "") {
      this._request++;
      this._pending = null;
      if (!notice) this._binding = null;
      this.setData({
        code: "",
        preview: null,
        consent: false,
        pending: false,
        submitting: false,
        loading: false,
        errorMessage,
        notice,
      });
    },
    discardChangedOwner(runtime) {
      if (!this._binding || sameOwner(this._binding, readOwner(runtime))) return false;
      this.clearInvitation("登录状态已变化，请重新填写邀请码");
      return true;
    },
    onCodeInput(event) {
      const runtime = app();
      if (!this._active || this.discardChangedOwner(runtime) || this._pending || this._working)
        return;
      this._binding = readOwner(runtime);
      this._request++;
      this.setData({
        code: String(event.detail.value || "").trim(),
        preview: null,
        consent: false,
        errorMessage: "",
        notice: "",
      });
    },
    onConsentChange(event) {
      if (
        !this._active ||
        this.discardChangedOwner(app()) ||
        this._pending ||
        this._working ||
        !this.data.preview
      )
        return;
      this.setData({ consent: (event.detail.value || []).includes("consent") });
    },
    async loadPreview() {
      const runtime = app();
      if (!this._active || this.discardChangedOwner(runtime) || this._working || this._pending)
        return;
      const code = this.data.code;
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/.test(
          code,
        )
      ) {
        this.setData({ errorMessage: "请填写管理员提供的完整邀请码" });
        return;
      }
      this._working = true;
      const version = ++this._request;
      const isCurrent = () =>
        this._active && version === this._request && !this.discardChangedOwner(runtime);
      this.setData({ loading: true, preview: null, consent: false, errorMessage: "", notice: "" });
      try {
        if (!runtime || typeof runtime.ensureAuthenticated !== "function")
          throw new Error("登录服务暂时不可用");
        await runtime.ensureAuthenticated();
        if (!isCurrent()) return;
        const owner = readOwner(runtime);
        if (!owner) throw new Error("请重新登录后确认");
        this._binding = owner;
        const value = await api.previewPeopleBinding(code);
        if (!isCurrent()) return;
        this.setData({ preview: value });
      } catch (error) {
        if (isCurrent())
          this.setData({
            errorMessage: getUserMessage(
              error,
              "邀请码已过期、失效或资料已变化，请联系管理员重新邀请",
            ),
          });
      } finally {
        this._working = false;
        if (this._active && version === this._request) this.setData({ loading: false });
      }
    },
    async confirmBinding() {
      const runtime = app();
      if (!this._active || this.discardChangedOwner(runtime) || this._working) return;
      if (!this._pending) {
        if (!this._binding || !this.data.preview || !this.data.consent) {
          this.setData({ errorMessage: "请核对人物资料并确认这是本人" });
          return;
        }
        this._pending = {
          operation: makeKey(),
          code: this.data.code,
          expected_version: this.data.preview.profile_version,
          peopleProfileId: this.data.preview.people_profile_id,
        };
      }
      const pending = this._pending,
        version = ++this._request;
      const isCurrent = () =>
        this._active && version === this._request && !this.discardChangedOwner(runtime);
      this._working = true;
      this.setData({ submitting: true, pending: true, errorMessage: "" });
      try {
        const value = await api.acceptPeopleBinding(
          { code: pending.code, expected_version: pending.expected_version, consent: true },
          pending.operation,
        );
        if (!isCurrent()) return;
        if (value.people_profile_id !== pending.peopleProfileId)
          throw new Error("绑定回执身份不一致");
        this._pending = null;
        this.setData({
          code: "",
          preview: null,
          consent: false,
          pending: false,
          notice:
            value.status === "active"
              ? "本人资料绑定已确认，可返回我的权益查看"
              : "该绑定已撤销，原记录保留，请联系管理员核对",
        });
      } catch (error) {
        if (!isCurrent()) return;
        const status = Number(error && error.statusCode);
        if ([400, 401, 403, 404, 409, 413, 415, 422].includes(status)) {
          this._pending = null;
          this.setData({ pending: false, preview: null, consent: false });
        }
        this.setData({
          errorMessage: getUserMessage(
            error,
            this._pending
              ? "确认结果暂时未知，请点击核对原请求；离开页面后可在我的权益查看绑定状态"
              : "确认未完成，请联系管理员核对邀请码",
          ),
        });
      } finally {
        this._working = false;
        if (this._active && version === this._request) this.setData({ submitting: false });
      }
    },
    backToBenefits() {
      if (!this._active || !this.data.notice || typeof wx === "undefined") return;
      const route = "pages/my-benefits/index";
      const redirect = () => {
        if (typeof wx.redirectTo === "function") wx.redirectTo({ url: `/${route}` });
      };
      const pages = typeof getCurrentPages === "function" ? getCurrentPages() : [];
      const previous = pages[pages.length - 2];
      if (previous?.route === route && typeof wx.navigateBack === "function")
        wx.navigateBack({ delta: 1, fail: redirect });
      else redirect();
    },
  };
}
if (typeof Page === "function") Page(createPeopleBindingPageDefinition());
module.exports = { createPeopleBindingPageDefinition };
