"use strict";

const { syncTabBar } = require("../../utils/tab-bar");

const {
  groupPastActivities,
  projectPastActivitiesPage,
} = require("../../features/past-activities/model");
const { xiangwanApi } = require("../../services/xiangwan-api");
const { readActivityPage } = require("../../utils/activity-page-read");
const { getUserMessage } = require("../../utils/errors");

function currentApiBaseUrl() {
  if (typeof getApp !== "function") return "";
  try {
    const app = getApp();
    return String((app && app.globalData && app.globalData.apiBaseUrl) || "").trim();
  } catch (_error) {
    return "";
  }
}

const ACTIVITY_FILTERS = Object.freeze([{ value: "all", label: "全部" }]);

function createPastActivitiesPageDefinition(api = xiangwanApi) {
  return {
    data: {
      activityFilters: ACTIVITY_FILTERS,
      activityTabKey: "all",
      activityTypesLoading: false,
      activityTypesError: "",
      filter: { activityType: "all", limit: 20 },
      items: [],
      seriesGroups: [],
      nextCursor: "",
      loading: true,
      loadingMore: false,
      loadMoreError: "",
      errorMessage: "",
      emptyMessage: "",
    },

    onLoad() {
      this._active = true;
      void this.loadPastActivities(false);
    },

    onShow() {
      syncTabBar(this, "pages/past-activities/index");
      this._active = true;
      if (this._refreshOnShow) {
        this._refreshOnShow = false;
        void this.loadPastActivities(false, { preserveWindow: true });
      }
    },

    onHide() {
      this._active = false;
      this._refreshOnShow = true;
      this._requestVersion = Number(this._requestVersion || 0) + 1;
      this._typeReadVersion = Number(this._typeReadVersion || 0) + 1;
      this.setData({ activityTypesLoading: false });
    },

    onUnload() {
      this._active = false;
      this._requestVersion = Number(this._requestVersion || 0) + 1;
    },

    async refreshActivityTypes() {
      if (!this._active || typeof api.getActivityTypes !== "function") return;
      const version = (this._typeReadVersion = Number(this._typeReadVersion || 0) + 1);
      const isCurrent = () => this._active && version === this._typeReadVersion;
      this.setData({ activityTypesLoading: true, activityTypesError: "" });
      try {
        const types = await api.getActivityTypes(true);
        if (!isCurrent()) return;
        const activityFilters = [
          { value: "all", label: "全部" },
          ...types.map((item) => ({ value: item.code, label: item.name })),
        ];
        const selected = activityFilters.find(
          (item) => item.value === this.data.filter.activityType,
        );
        const typeNames = new Map(types.map((item) => [item.code, item.name]));
        const items = this.data.items.map((item) => ({
          ...item,
          activityType: typeNames.get(item.activityTypeCode) || item.activityType,
        }));
        this.setData({
          activityFilters,
          activityTabKey: activityFilters.map((item) => item.value).join(","),
          items,
          seriesGroups: groupPastActivities(items),
          activityTypesError: "",
          "filter.activityType": selected ? selected.value : "all",
        });
        if (!selected) {
          await this.loadPastActivities(false, { refreshTypes: false });
        }
      } catch (error) {
        if (isCurrent())
          this.setData({ activityTypesError: getUserMessage(error, "分类暂未更新，请重试") });
      } finally {
        if (this._active && version === this._typeReadVersion)
          this.setData({ activityTypesLoading: false });
      }
    },

    onPullDownRefresh() {
      return this.loadPastActivities(false, { preserveWindow: true });
    },

    onReachBottom() {
      if (this.data.nextCursor && !this.data.loadingMore && !this.data.loadMoreError) {
        void this.loadPastActivities(true);
      }
    },

    async loadPastActivities(append, options = {}) {
      if (
        append &&
        (!this.data.nextCursor ||
          this.data.loading ||
          this.data.loadingMore ||
          this.data.errorMessage)
      )
        return;
      const version = Number(this._requestVersion || 0) + 1;
      this._requestVersion = version;
      const isCurrent = () => this._active && version === this._requestVersion;
      const filterKey = JSON.stringify(this.data.filter);
      const retainedCount =
        options.preserveWindow && this._loadedFilterKey === filterKey ? this.data.items.length : 0;
      const filter = { ...this.data.filter, cursor: append ? this.data.nextCursor : "" };
      if (!append) {
        this._typeReadVersion = Number(this._typeReadVersion || 0) + 1;
        this.setData({ activityTypesLoading: false });
      }
      this.setData(
        append
          ? { loadingMore: true, loadMoreError: "" }
          : {
              loading: true,
              loadingMore: false,
              errorMessage: "",
              loadMoreError: "",
              emptyMessage: "",
            },
      );
      try {
        if (!append && options.refreshTypes !== false) void this.refreshActivityTypes();

        const response = await readActivityPage(
          (query) => api.getPastActivities(query, { hydrateTypes: false }),
          filter,
          "items",
          retainedCount,
          isCurrent,
        );
        if (!isCurrent()) return;
        const page = projectPastActivitiesPage(response, { apiBaseUrl: currentApiBaseUrl() });
        const typeNames = new Map(
          this.data.activityFilters.map((item) => [item.value, item.label]),
        );
        const items = (append ? mergePastActivities(this.data.items, page.items) : page.items).map(
          (item) => ({
            ...item,
            activityType: typeNames.get(item.activityTypeCode) || item.activityType,
          }),
        );
        this._loadedFilterKey = filterKey;
        this.setData({
          items,
          seriesGroups: groupPastActivities(items),
          nextCursor: page.nextCursor,
          emptyMessage: items.length ? "" : "暂时还没有往期活动",
        });
      } catch (error) {
        if (!isCurrent()) return;
        if (append && Number(error && error.statusCode) === 409) {
          return this.loadPastActivities(false, { preserveWindow: true });
        }
        this.setData({
          [append ? "loadMoreError" : "errorMessage"]: getUserMessage(
            error,
            "往期活动加载失败，请稍后重试",
          ),
        });
      } finally {
        if (this._active && version === this._requestVersion) {
          this.setData({ loading: false, loadingMore: false });
        }
        if (
          version === this._requestVersion &&
          typeof wx !== "undefined" &&
          typeof wx.stopPullDownRefresh === "function"
        ) {
          wx.stopPullDownRefresh();
        }
      }
    },

    selectActivity(event) {
      const value = String(
        (event.detail && event.detail.value) ||
          (event.currentTarget &&
            event.currentTarget.dataset &&
            event.currentTarget.dataset.value) ||
          "",
      ).trim();
      if (value === "excellent_works") {
        if (typeof wx !== "undefined" && wx.navigateTo)
          wx.navigateTo({ url: "/pages/works/index" });
        return;
      }
      if (!value || value === this.data.filter.activityType) return;
      this.setData({ "filter.activityType": value });
      void this.loadPastActivities(false);
    },

    retryMore() {
      return this.loadPastActivities(true);
    },

    retry() {
      void this.loadPastActivities(false, { preserveWindow: true });
    },

    onPastCoverImageError(event) {
      const { instanceId, url } = event.currentTarget.dataset;
      if (!instanceId || !url) return;
      const index = this.data.items.findIndex((item) => item.instanceId === instanceId);
      if (index < 0 || this.data.items[index].coverImageUrl !== url) return;
      const items = this.data.items.slice();
      items[index] = { ...items[index], coverImageUrl: "" };
      this.setData({ items, seriesGroups: groupPastActivities(items) });
    },

    openReview(event) {
      const instanceId = String(event.currentTarget.dataset.instanceId || "").trim();
      if (!instanceId || typeof wx === "undefined" || typeof wx.navigateTo !== "function") return;
      wx.navigateTo({
        url: `/pages/activity-review/index?instance_id=${encodeURIComponent(instanceId)}`,
      });
    },

    onShareAppMessage() {
      return { title: "享玩 AI 往期活动", path: "/pages/past-activities/index" };
    },
  };
}

function mergePastActivities(current, incoming) {
  const seen = new Set();
  return [
    ...(Array.isArray(current) ? current : []),
    ...(Array.isArray(incoming) ? incoming : []),
  ].filter((item) => {
    const id = String((item && item.instanceId) || "");
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

if (typeof Page === "function") Page(createPastActivitiesPageDefinition());

module.exports = { createPastActivitiesPageDefinition, mergePastActivities };
