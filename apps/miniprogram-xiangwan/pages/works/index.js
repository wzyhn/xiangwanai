"use strict";
const { canonicalUUID, xiangwanApi } = require("../../services/xiangwan-api");
const { joinXiangwanMediaUrl } = require("../../utils/media-url");
const { getUserMessage } = require("../../utils/errors");
function baseURL() {
  try {
    return getApp().globalData.apiBaseUrl || "";
  } catch (_) {
    return "";
  }
}
function createWorksPageDefinition(api = xiangwanApi) {
  return {
    data: {
      loading: true,
      loadingMore: false,
      errorMessage: "",
      items: [],
      hasMore: false,
      instanceTitle: "",
      isActivityList: true,
      invalidRoute: false,
      failedImages: {},
    },
    onLoad(options = {}) {
      this._active = true;
      this._page = 0;
      try {
        this._instanceId = Object.prototype.hasOwnProperty.call(options, "instance_id")
          ? canonicalUUID(options.instance_id, "作品活动")
          : "";
      } catch (_) {
        this.setData({ loading: false, invalidRoute: true, errorMessage: "作品活动链接已失效" });
        return;
      }
      this.setData({ isActivityList: !this._instanceId });
      this._skipShow = true;
      void this.load(false);
    },
    onShow() {
      this._active = true;
      if (this._skipShow) {
        this._skipShow = false;
        return;
      }
      if (!this.data.invalidRoute) void this.load(false);
    },
    onHide() {
      this._active = false;
      this._requestVersion = (this._requestVersion || 0) + 1;
      this.setData({ loadingMore: false });
    },
    onUnload() {
      this.onHide();
    },
    onPullDownRefresh() {
      if (this.data.invalidRoute) {
        if (typeof wx !== "undefined" && typeof wx.stopPullDownRefresh === "function")
          wx.stopPullDownRefresh();
        return;
      }
      return this.load(false);
    },
    onReachBottom() {
      if (this.data.hasMore && !this.data.loading && !this.data.loadingMore) return this.load(true);
    },
    async load(more = false) {
      if (
        !this._active ||
        this.data.invalidRoute ||
        (more && (this.data.loadingMore || this.data.loading))
      )
        return;
      const seq = (this._requestVersion = (this._requestVersion || 0) + 1);
      const page = more ? this._page + 1 : 1;
      this.setData(
        more
          ? { loadingMore: true, errorMessage: "" }
          : { loading: true, loadingMore: false, errorMessage: "" },
      );
      try {
        const response = this._instanceId
          ? await api.getPublicWorks(this._instanceId, page)
          : await api.getPublicWorkActivities(page);
        if (!this._active || seq !== this._requestVersion) return;
        const incoming = response.items.map((item) => ({
          ...item,
          key: item.id || item.instance_id,
          cover: joinXiangwanMediaUrl(baseURL(), item.cover_image_url),
          kindLabel: { image: "图片", video: "视频", link: "链接" }[item.kind] || "",
        }));
        const items = more ? [...this.data.items, ...incoming] : incoming;
        const unique = [...new Map(items.map((item) => [item.key, item])).values()];
        this._page = page;
        this.setData({
          items: unique,
          hasMore: page * 20 < response.total,
          instanceTitle: incoming[0]?.instance_title || this.data.instanceTitle,
          failedImages: more ? this.data.failedImages : {},
        });
      } catch (error) {
        if (this._active && seq === this._requestVersion)
          this.setData({ errorMessage: getUserMessage(error, "作品加载失败，请重试") });
      } finally {
        if (this._active && seq === this._requestVersion) {
          this.setData({ loading: false, loadingMore: false });
          if (typeof wx !== "undefined" && typeof wx.stopPullDownRefresh === "function")
            wx.stopPullDownRefresh();
        }
      }
    },
    retry() {
      if (!this.data.invalidRoute) return this.load(false);
      if (typeof wx !== "undefined" && typeof wx.redirectTo === "function")
        wx.redirectTo({ url: "/pages/works/index" });
    },
    loadMore() {
      void this.load(true);
    },
    open(event) {
      const raw = event.currentTarget.dataset.id;
      try {
        const id = canonicalUUID(raw, "作品");
        if (typeof wx !== "undefined" && wx.navigateTo)
          wx.navigateTo({
            url: this._instanceId
              ? `/pages/work-detail/index?work_id=${id}`
              : `/pages/works/index?instance_id=${id}`,
          });
      } catch (_) {
        this.setData({ errorMessage: "作品链接暂不可用，请刷新列表" });
      }
    },
    imageError(event) {
      const { id, url } = event.currentTarget.dataset;
      if (
        !this._active ||
        !url ||
        !this.data.items.some((item) => item.key === id && item.cover === url)
      )
        return;
      this.setData({ failedImages: { ...this.data.failedImages, [id]: url } });
    },
    onShareAppMessage() {
      return {
        title: this.data.instanceTitle
          ? `${this.data.instanceTitle} · 优秀作品`
          : "享玩 AI 优秀作品",
        path: "/pages/works/index" + (this._instanceId ? `?instance_id=${this._instanceId}` : ""),
      };
    },
  };
}
if (typeof Page === "function") Page(createWorksPageDefinition());
module.exports = { createWorksPageDefinition };
