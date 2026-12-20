"use strict";
const {
  isCurrentGroupJoinImageEvent,
  measureGroupJoinBody,
} = require("../../utils/tdesign-feedback");
const { canonicalUUID, xiangwanApi } = require("../../services/xiangwan-api");
const { projectRegistrationDetail } = require("../../features/registrations/model");
const {
  groupJoinImageForRegistration,
  successfulRegistration,
} = require("../../features/orders/result");
const { binding, assertBinding } = require("../../features/registration/preparation");
const { getUserMessage } = require("../../utils/errors");
const { formatSessionRange } = require("../../utils/format");
function optionalRegistrationId(value) {
  try {
    return canonicalUUID(value, "报名记录");
  } catch (_) {
    return "";
  }
}
function sessionTimeText(start, end) {
  return start && end && !Number.isNaN(Date.parse(start)) && !Number.isNaN(Date.parse(end))
    ? formatSessionRange(start, end)
    : "";
}
function createRegistrationSuccessPageDefinition(api = xiangwanApi) {
  return {
    data: {
      loading: true,
      canRetry: false,
      errorMessage: "",
      confirmed: false,
      sessionTitle: "",
      sessionTime: "",
      venue: "",
      groupJoinImageUrl: "",
      groupJoinHint: "",
      groupJoinConfigured: false,
      deliveryMode: "",
      groupJoinOrderId: "",
      groupJoinImageFailed: false,
      groupJoinImageHeight: 0,
      groupJoinImageVersion: 0,
      groupJoinBodyHeight: 0,
      groupJoinVisible: false,
      groupJoinLoading: false,
      groupJoinError: "",
    },
    onLoad(options = {}) {
      this._active = true;
      this._registrationId = optionalRegistrationId(options.registration_id);
      if (!this._registrationId) {
        this.setData({ loading: false, errorMessage: "报名记录无效，请到我的报名核对" });
        return;
      }
      this.setData({ canRetry: true });
      this._skipShow = true;
      void this.loadResult();
    },
    onShow() {
      this._active = true;
      if (this._skipShow) {
        this._skipShow = false;
        return;
      }
      if (this._registrationId) void this.loadResult();
    },
    onHide() {
      this._active = false;
      this._version = (this._version || 0) + 1;
      this._groupVersion = (this._groupVersion || 0) + 1;
      this.setData({
        confirmed: false,
        groupJoinVisible: false,
        groupJoinLoading: false,
        groupJoinError: "",
        sessionTitle: "",
        sessionTime: "",
        venue: "",
        groupJoinOrderId: "",
        groupJoinImageUrl: "",
        groupJoinHint: "",
        groupJoinImageFailed: false,
        groupJoinConfigured: false,
        deliveryMode: "",
      });
      this._owner = null;
    },
    onUnload() {
      this.onHide();
    },
    async loadResult() {
      const version = (this._version = (this._version || 0) + 1);
      this.closeGroupJoin();
      this.setData({
        loading: true,
        confirmed: false,
        errorMessage: "",
        groupJoinConfigured: false,
        groupJoinImageUrl: "",
        groupJoinHint: "",
        groupJoinImageFailed: false,
      });
      this._owner = null;
      try {
        const app = getApp();
        await app.ensureAuthenticated({ collectContact: false });
        const owner = binding(app);
        assertBinding(app, owner);
        const raw = await api.getMyRegistrationDetail(this._registrationId);
        assertBinding(app, owner);
        if (!this._active || version !== this._version) return;
        const groupJoinImageUrl = groupJoinImageForRegistration(
          raw,
          this._registrationId,
          "",
          app.globalData && app.globalData.apiBaseUrl,
        );
        const view = projectRegistrationDetail(raw);
        this._owner = owner;
        this.setData({
          confirmed: true,
          sessionTitle: view.title,
          sessionTime: sessionTimeText(
            raw.registration.session_start_at,
            raw.registration.session_end_at,
          ),
          venue: view.location,
          groupJoinImageUrl,
          groupJoinHint: groupJoinImageUrl
            ? String(raw.group_join_hint || "长按识别二维码进群，获取活动通知与参与指引。")
            : "",
          groupJoinConfigured: Boolean(groupJoinImageUrl),
          deliveryMode: raw.registration.delivery_mode === "online" ? "online" : "offline",
          groupJoinOrderId: view.orderId ? optionalRegistrationId(view.orderId) : "",
        });
      } catch (error) {
        if (this._active && version === this._version)
          this.setData({ errorMessage: getUserMessage(error, "报名结果暂无法确认，请重新查询") });
      } finally {
        if (this._active && version === this._version) this.setData({ loading: false });
      }
    },
    async openGroupJoin() {
      if (!this._active || !this.data.confirmed || this.data.groupJoinLoading) return;
      const version = (this._groupVersion = (this._groupVersion || 0) + 1);
      this._groupImageRatio = 0;
      this.setData({
        groupJoinImageHeight: 0,
        groupJoinImageVersion: version,
        groupJoinBodyHeight: 0,
        groupJoinVisible: true,
        groupJoinLoading: true,
        groupJoinError: "",
        groupJoinImageUrl: "",
        groupJoinHint: "",
        groupJoinImageFailed: false,
      });
      try {
        const app = getApp();
        assertBinding(app, this._owner);
        const raw = await api.getMyRegistrationDetail(this._registrationId);
        assertBinding(app, this._owner);
        if (
          !successfulRegistration(raw) ||
          raw.registration.registration_id !== this._registrationId
        ) {
          const error = new Error("报名状态已变化，请查看最新预约进度");
          error.registrationChanged = true;
          throw error;
        }
        const image = groupJoinImageForRegistration(
          raw,
          this._registrationId,
          "",
          app.globalData && app.globalData.apiBaseUrl,
        );
        if (!this._active || version !== this._groupVersion) return;
        this.setData({
          groupJoinImageUrl: image,
          groupJoinHint: image
            ? String(raw.group_join_hint || "长按识别二维码进群，获取活动通知与参与指引。")
            : "",
          groupJoinConfigured: Boolean(image),
          groupJoinOrderId: optionalRegistrationId(
            raw.registration.order && raw.registration.order.order_id,
          ),
          groupJoinError: image ? "" : "暂未配置进群二维码，请查看报名进度或联系活动负责人",
        });
      } catch (error) {
        if (this._active && version === this._groupVersion) {
          const message = getUserMessage(error, "暂时无法核对进群信息，请重试");
          this.setData({
            groupJoinError: message,
            ...(error.registrationChanged
              ? {
                  confirmed: false,
                  groupJoinVisible: false,
                  groupJoinConfigured: false,
                  groupJoinOrderId: "",
                  groupJoinImageUrl: "",
                  groupJoinHint: "",
                  errorMessage: message,
                }
              : {}),
          });
        }
      } finally {
        if (this._active && version === this._groupVersion)
          this.setData({ groupJoinLoading: false }, () => measureGroupJoinBody(this));
      }
    },
    closeGroupJoin(event) {
      if (event && event.detail && event.detail.visible === true) return;
      this._groupVersion = (this._groupVersion || 0) + 1;
      this.setData({ groupJoinVisible: false, groupJoinLoading: false, groupJoinImageUrl: "" });
    },
    openGroupOrder() {
      if (
        !this._active ||
        !this.data.groupJoinOrderId ||
        typeof wx === "undefined" ||
        !wx.navigateTo
      )
        return;
      try {
        assertBinding(getApp(), this._owner);
      } catch (_) {
        this.closeGroupJoin();
        return;
      }
      wx.navigateTo({
        url: `/pages/order-detail/index?order_id=${encodeURIComponent(this.data.groupJoinOrderId)}`,
      });
    },
    previewGroupImage() {
      if (
        !this._active ||
        !this.data.confirmed ||
        !this.data.groupJoinVisible ||
        !this.data.groupJoinImageUrl ||
        typeof wx === "undefined" ||
        typeof wx.previewImage !== "function"
      )
        return;
      try {
        assertBinding(getApp(), this._owner);
      } catch (_) {
        this.onHide();
        return;
      }
      if (this.data.groupJoinImageFailed) return;
      wx.previewImage({
        current: this.data.groupJoinImageUrl,
        urls: [this.data.groupJoinImageUrl],
      });
    },
    groupImageLoaded(event) {
      if (isCurrentGroupJoinImageEvent(this, event)) measureGroupJoinBody(this, event);
    },
    groupImageError(event) {
      if (!isCurrentGroupJoinImageEvent(this, event)) return;
      this._groupImageRatio = 0;
      this.setData({ groupJoinImageFailed: true }, () => measureGroupJoinBody(this));
    },
    retry() {
      if (this._registrationId) void this.loadResult();
    },
    openRegistrationDetail() {
      if (typeof wx === "undefined") return;
      wx.reLaunch({
        url: this._registrationId
          ? `/pages/registration-detail/index?registration_id=${this._registrationId}`
          : "/pages/my-registrations/index",
      });
    },
    backToHome() {
      if (typeof wx !== "undefined") wx.switchTab({ url: "/pages/index/index" });
    },
  };
}
if (typeof Page === "function") Page(createRegistrationSuccessPageDefinition());
module.exports = {
  createRegistrationSuccessPageDefinition,
  optionalRegistrationId,
  sessionTimeText,
};
