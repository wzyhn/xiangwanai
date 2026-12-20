"use strict";

const { projectSessionCollection } = require("../../features/past-activities/model");
const { canonicalUUID, xiangwanApi } = require("../../services/xiangwan-api");
const { getUserMessage } = require("../../utils/errors");

function createSessionCollectionPageDefinition(api = xiangwanApi) {
  return {
    data: {
      loading: true,
      errorMessage: "",
      emptyMessage: "",
      collection: null,
      canRetry: false,
      navigationError: "",
      heading: {
        eyebrow: "选择场次",
        title: "选择活动场次",
        subtitle: "选一个合适的时间，进入详情确认地点与报名状态",
      },
    },

    onLoad(options = {}) {
      this._active = true;
      this._skipShow = true;
      this._autoRedirect = true;
      const instanceId = String(options.instance_id || "").trim();
      const seriesId = String(options.series_id || "").trim();
      if ([instanceId, seriesId].filter(Boolean).length !== 1) {
        this.setData({ loading: false, errorMessage: "场次链接无效" });
        return;
      }
      try {
        if (seriesId) {
          this._sourceKind = "series";
          this._sourceId = canonicalUUID(seriesId, "活动系列");
          this.setData({
            heading: {
              eyebrow: "收藏活动",
              title: "选择收藏活动场次",
              subtitle: "看看收藏活动的时间安排，选择适合你的一场",
            },
          });
        } else {
          this._sourceKind = "instance";
          this._sourceId = canonicalUUID(instanceId, "活动期次");
          this.setData({
            heading: {
              eyebrow: "后续场次",
              title: "选择下一期场次",
              subtitle: "选一个合适的时间，进入详情确认地点与报名状态",
            },
          });
        }
        this.setData({ canRetry: true });
      } catch (error) {
        this.setData({ loading: false, errorMessage: getUserMessage(error, "场次链接无效") });
        return;
      }
      void this.loadSessions();
    },

    onShow() {
      this._active = true;
      if (this._skipShow) {
        this._skipShow = false;
        return;
      }
      if (this.data.canRetry) void this.loadSessions();
    },

    onHide() {
      this._active = false;
      this._autoRedirect = false;
      this._requestVersion = Number(this._requestVersion || 0) + 1;
      this._navigating = false;
    },

    onUnload() {
      this.onHide();
    },

    async loadSessions() {
      if (!this._active || !this._sourceId) return;
      const version = Number(this._requestVersion || 0) + 1;
      this._requestVersion = version;
      this.setData({ loading: true, errorMessage: "", emptyMessage: "", navigationError: "" });
      try {
        const response =
          this._sourceKind === "series"
            ? await api.getSeriesSessions(this._sourceId)
            : await api.getInstanceSessions(this._sourceId);
        const collection = projectSessionCollection(response);
        if (!this._active || version !== this._requestVersion) return;
        const autoRedirect = this._autoRedirect;
        this._autoRedirect = false;
        if (autoRedirect && collection.action === "session_detail" && collection.directSessionId) {
          this.setData({ collection });
          if (this.navigateToSession(collection.directSessionId, true, collection)) return;
        }
        this.setData({
          collection,
          emptyMessage: collection.sessions.length
            ? ""
            : this._sourceKind === "series"
              ? "该收藏暂时没有可查看的场次"
              : "下一期暂时没有可查看的场次",
        });
      } catch (error) {
        if (this._active && version === this._requestVersion) {
          this.setData({ errorMessage: getUserMessage(error, "活动场次加载失败") });
        }
      } finally {
        if (this._active && version === this._requestVersion) {
          this.setData({ loading: false });
        }
      }
    },

    retry() {
      if (this.data.canRetry) void this.loadSessions();
    },

    openSession(event) {
      this.navigateToSession(
        event && event.currentTarget && event.currentTarget.dataset.sessionId,
        false,
      );
    },

    navigateToSession(value, replace, collectionOverride = null) {
      if (!this._active || this._navigating) return false;
      let sessionId;
      try {
        sessionId = canonicalUUID(value, "活动场次");
      } catch (_error) {
        return false;
      }
      if (typeof wx === "undefined") return false;
      const collection = collectionOverride || this.data.collection;
      const selectedSession =
        collection && Array.isArray(collection.sessions)
          ? collection.sessions.find((session) => session.sessionId === sessionId)
          : null;
      if (!selectedSession) return false;
      const opensReview = Boolean(selectedSession && selectedSession.reviewPath);
      let reviewInstanceId = "";
      if (opensReview) {
        try {
          reviewInstanceId = canonicalUUID(collection && collection.instanceId, "活动期次");
        } catch (_error) {
          return false;
        }
      }
      const url = opensReview
        ? `/pages/activity-review/index?instance_id=${encodeURIComponent(reviewInstanceId)}`
        : `/pages/session-detail/index?session_id=${encodeURIComponent(sessionId)}`;
      const navigate =
        replace && typeof wx.redirectTo === "function"
          ? wx.redirectTo
          : typeof wx.navigateTo === "function"
            ? wx.navigateTo
            : null;
      if (!navigate) return false;
      const version = this._requestVersion;
      const current = () => this._active && version === this._requestVersion;
      const fail = () => {
        if (!current()) return;
        this._navigating = false;
        this.setData({ navigationError: "活动页面打开失败，请重新点击场次" });
      };
      this._navigating = true;
      this.setData({ navigationError: "" });
      try {
        navigate.call(wx, {
          url,
          fail,
          success: () => {
            if (current()) this._navigating = false;
          },
        });
      } catch (_error) {
        fail();
      }
      return true;
    },
  };
}

if (typeof Page === "function") Page(createSessionCollectionPageDefinition());

module.exports = { createSessionCollectionPageDefinition };
