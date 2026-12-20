"use strict";
const {
  createActivityReviewPageDefinition,
  currentApiBaseUrl,
} = require("../../features/past-activities/review-page");
const { projectReviewDocument } = require("../../features/past-activities/model");
const { joinXiangwanMediaUrl } = require("../../utils/media-url");
const { canonicalUUID, xiangwanApi } = require("../../services/xiangwan-api");
const { getUserMessage } = require("../../utils/errors");
function createWorkDetailPageDefinition(api = xiangwanApi) {
  const shared = createActivityReviewPageDefinition(api);
  return {
    ...shared,
    data: { ...shared.data, work: null },
    onLoad(options = {}) {
      this._active = true;
      this._visible = true;
      try {
        this._workId = canonicalUUID(options.work_id, "作品");
      } catch (_) {
        this.setData({ loading: false, errorMessage: "作品链接已失效，请从优秀作品重新打开" });
        return;
      }
      this._skipShowRefresh = true;
      this.setData({ canRetry: true });
      void this.loadReview();
    },
    onShow() {
      this._active = true;
      this._visible = true;
      if (this._skipShowRefresh) {
        this._skipShowRefresh = false;
        return;
      }
      if (this._workId) void this.loadReview();
    },
    onPullDownRefresh() {
      if (this._workId) return this.loadReview();
      if (typeof wx !== "undefined" && wx.stopPullDownRefresh) wx.stopPullDownRefresh();
    },
    async loadReview() {
      if (!this._workId) return;
      const version = (this._requestVersion = (this._requestVersion || 0) + 1);
      if (this._downloadTask?.abort) this._downloadTask.abort();
      this.setData({
        loading: true,
        errorMessage: "",
        review: null,
        work: null,
        resourceErrors: {},
        resourceErrorMessage: "",
        downloading: false,
      });
      try {
        const result = await api.getPublicWork(this._workId);
        if (!this._active || version !== this._requestVersion) return;
        const work = result.work;
        this._instanceId = canonicalUUID(work.instance_id, "作品活动");
        this.setData({
          work,
          review: {
            heroImageUrl: joinXiangwanMediaUrl(currentApiBaseUrl(), work.cover_image_url),
            instanceTitle: work.title,
            contentBlocks: [],
            documents: result.documents.map((doc) => ({
              ...projectReviewDocument(doc, currentApiBaseUrl()),
              kind: "work",
            })),
          },
          failedImages: {},
          reviewRenderVersion: version,
        });
      } catch (error) {
        if (this._active && version === this._requestVersion)
          this.setData({ errorMessage: getUserMessage(error, "作品暂不可用，请稍后重试") });
      } finally {
        if (this._active && version === this._requestVersion) {
          this.setData({ loading: false });
          if (typeof wx !== "undefined" && typeof wx.stopPullDownRefresh === "function")
            wx.stopPullDownRefresh();
        }
      }
    },
    openExternalResource(event) {
      if (!this._active || this.data.loading || this.data.errorMessage) return;
      let block;
      try {
        block = canonicalUUID(event.currentTarget.dataset.blockId, "作品资料");
      } catch (_) {
        this.reportResourceError("作品链接暂不可用");
        return;
      }
      if (typeof wx !== "undefined" && wx.navigateTo)
        wx.navigateTo({
          url: `/pages/external-resource/index?work_id=${this._workId}&block_id=${block}`,
          fail: () => this.reportResourceError("作品链接打开失败，请重试", block),
        });
    },
    browseWorks() {
      if (!this._active || typeof wx === "undefined") return;
      const route = "pages/works/index";
      const instanceId = this._instanceId || "";
      const redirect = () => {
        if (typeof wx.redirectTo === "function") {
          const query = instanceId ? `?instance_id=${encodeURIComponent(instanceId)}` : "";
          wx.redirectTo({ url: `/${route}${query}` });
        }
      };
      const pages = typeof getCurrentPages === "function" ? getCurrentPages() : [];
      const previous = pages[pages.length - 2];
      if (
        previous?.route === route &&
        previous._instanceId === instanceId &&
        !previous.data?.invalidRoute &&
        typeof wx.navigateBack === "function"
      )
        wx.navigateBack({ delta: 1, fail: redirect });
      else redirect();
    },
    onShareAppMessage() {
      return {
        title: this.data.work?.title || "享玩 AI 优秀作品",
        path: this._workId
          ? `/pages/work-detail/index?work_id=${this._workId}`
          : "/pages/works/index",
      };
    },
  };
}
if (typeof Page === "function") Page(createWorkDetailPageDefinition());
module.exports = { createWorkDetailPageDefinition };
