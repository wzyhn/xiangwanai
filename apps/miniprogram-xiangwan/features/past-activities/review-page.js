"use strict";

const { projectActivityReview } = require("./model");
const { canonicalUUID, xiangwanApi } = require("../../services/xiangwan-api");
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

function renderedReviewDataset(page, event) {
  const dataset = event?.currentTarget?.dataset;
  return page._active &&
    !page.data.loading &&
    page.data.review &&
    dataset &&
    Number(dataset.revision) === page.data.reviewRenderVersion
    ? dataset
    : null;
}

function createActivityReviewPageDefinition(api = xiangwanApi) {
  return {
    data: {
      loading: true,
      canRetry: false,
      errorMessage: "",
      resourceErrorMessage: "",
      failedImages: {},
      reviewRenderVersion: 0,
      downloading: false,
      downloadingBlockId: "",
      resourceErrors: {},
      review: null,
    },

    onLoad(options = {}) {
      this._active = true;
      try {
        this._instanceId = canonicalUUID(options.instance_id, "活动期次");
      } catch (_error) {
        this.setData({
          loading: false,
          errorMessage: "回顾链接已失效，请从往期活动重新打开",
        });
        return;
      }
      this.setData({ canRetry: true });
      this._skipShowRefresh = true;
      void this.loadReview();
    },

    onUnload() {
      this._active = false;
      this._requestVersion = Number(this._requestVersion || 0) + 1;
      if (this._downloadTask && typeof this._downloadTask.abort === "function")
        this._downloadTask.abort();
    },

    onShow() {
      this._active = true;
      this._visible = true;
      if (this._skipShowRefresh) {
        this._skipShowRefresh = false;
        return;
      }
      if (this._instanceId) void this.loadReview();
    },

    onHide() {
      this._active = false;
      this._visible = false;
      this._requestVersion = Number(this._requestVersion || 0) + 1;
      this._downloadVersion = Number(this._downloadVersion || 0) + 1;
      if (this._downloadTask && typeof this._downloadTask.abort === "function")
        this._downloadTask.abort();
      this.setData({ downloading: false, downloadingBlockId: "" });
    },

    onPullDownRefresh() {
      if (!this._instanceId) {
        if (typeof wx !== "undefined" && wx.stopPullDownRefresh) wx.stopPullDownRefresh();
        return Promise.resolve();
      }
      return this.loadReview();
    },

    async loadReview() {
      const version = Number(this._requestVersion || 0) + 1;
      this._requestVersion = version;
      if (this._downloadTask && typeof this._downloadTask.abort === "function")
        this._downloadTask.abort();
      this.setData({
        loading: true,
        review: null,
        errorMessage: "",
        resourceErrorMessage: "",
        downloading: false,
        downloadingBlockId: "",
        resourceErrors: {},
      });
      try {
        const review = projectActivityReview(await api.getPublicReview(this._instanceId), {
          apiBaseUrl: currentApiBaseUrl(),
        });
        if (!this._active || version !== this._requestVersion) return;
        this.setData({ review, failedImages: {}, reviewRenderVersion: version });
      } catch (error) {
        if (this._active && version === this._requestVersion) {
          this.setData({ errorMessage: getUserMessage(error, "活动回顾加载失败") });
        }
      } finally {
        if (this._active && version === this._requestVersion) {
          this.setData({ loading: false });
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

    retry() {
      if (this._instanceId) void this.loadReview();
    },

    browsePastActivities() {
      if (typeof wx !== "undefined" && typeof wx.switchTab === "function")
        wx.switchTab({ url: "/pages/past-activities/index" });
    },

    openNextInstance() {
      if (!this._active || this.data.loading || this.data.errorMessage) return;
      const next = this.data.review && this.data.review.nextInstance;
      if (!next || !next.available || typeof wx === "undefined") return;
      if (
        next.action === "session_detail" &&
        next.sessionId &&
        typeof wx.navigateTo === "function"
      ) {
        wx.navigateTo({
          url: `/pages/session-detail/index?session_id=${encodeURIComponent(next.sessionId)}`,
        });
        return;
      }
      if (
        next.action === "session_selection_required" &&
        next.instanceId &&
        typeof wx.navigateTo === "function"
      ) {
        wx.navigateTo({
          url: `/pages/session-collection/index?instance_id=${encodeURIComponent(next.instanceId)}`,
        });
      }
    },

    openExternalResource(event) {
      if (!this._active || this.data.loading || this.data.errorMessage) return;
      let blockId;
      try {
        blockId = canonicalUUID(event.currentTarget.dataset.blockId, "外部资源");
      } catch (_error) {
        this.reportResourceError("资源链接暂时无法打开");
        return;
      }
      if (!this._instanceId || typeof wx === "undefined" || !wx.navigateTo) {
        this.reportResourceError("资源链接暂时无法打开");
        return;
      }
      wx.navigateTo({
        url: `/pages/external-resource/index?instance_id=${encodeURIComponent(
          this._instanceId,
        )}&block_id=${encodeURIComponent(blockId)}`,
        fail: () => this.reportResourceError("资源链接打开失败，请稍后重试", blockId),
      });
    },

    openMediaResource(event) {
      if (!this._active || this._visible === false || this.data.downloading || this.data.loading)
        return;
      const url = String(event.currentTarget.dataset.url || "").trim();
      const blockId = String(event.currentTarget.dataset.blockId || "");
      const base = currentApiBaseUrl().replace(/\/+$/, "");
      if (
        !url ||
        !base ||
        !url.startsWith(`${base}/api/v1/xiangwan/media/`) ||
        typeof wx === "undefined" ||
        typeof wx.downloadFile !== "function"
      ) {
        this.reportResourceError("文件地址暂时无法使用", blockId);
        return;
      }
      const version = this._requestVersion;
      const downloadVersion = Number(this._downloadVersion || 0) + 1;
      this._downloadVersion = downloadVersion;
      const isCurrent = () =>
        this._active &&
        this._visible !== false &&
        version === this._requestVersion &&
        downloadVersion === this._downloadVersion;
      this.setData({
        resourceErrorMessage: "",
        downloading: true,
        downloadingBlockId: blockId,
        resourceErrors: { ...this.data.resourceErrors, [blockId]: "" },
      });
      this._downloadTask = wx.downloadFile({
        url,
        success: (result) => {
          if (!isCurrent()) return;
          if (
            Number(result && result.statusCode) === 200 &&
            result.tempFilePath &&
            typeof wx.openDocument === "function"
          ) {
            wx.openDocument({
              filePath: result.tempFilePath,
              showMenu: true,
              fail: () => {
                if (isCurrent()) this.reportResourceError("文件打开失败，请稍后重试", blockId);
              },
            });
            return;
          }
          this.reportResourceError("文件下载失败，请稍后重试", blockId);
        },
        fail: () => {
          if (isCurrent()) this.reportResourceError("文件下载失败，请稍后重试", blockId);
        },
        complete: () => {
          if (isCurrent()) this.setData({ downloading: false, downloadingBlockId: "" });
        },
      });
    },

    copyActivityLink(event) {
      if (!this._active || this.data.loading || this.data.errorMessage) return;
      const url = event.currentTarget.dataset.url;
      if (!this.data.review?.contentBlocks.some((block) => block.isLink && block.url === url))
        return;
      if (typeof wx === "undefined" || typeof wx.setClipboardData !== "function") return;
      wx.setClipboardData({
        data: url,
        fail: () => this.reportResourceError("链接暂时无法复制，请重试"),
      });
    },

    previewReviewImage(event) {
      const dataset = renderedReviewDataset(this, event);
      if (
        !dataset ||
        this.data.errorMessage ||
        typeof wx === "undefined" ||
        typeof wx.previewImage !== "function"
      )
        return;
      const review = this.data.review;
      const revision = this.data.reviewRenderVersion;
      const urls = [
        ...new Set(
          [
            review.heroImageUrl,
            ...review.contentBlocks.filter((block) => block.isImage).map((block) => block.imageUrl),
            ...review.documents
              .flatMap((document) => document.blocks)
              .filter((block) => block.available && block.isImage)
              .map((block) => block.mediaUrl),
          ].filter((url) => url && !this.data.failedImages[url]),
        ),
      ];
      const current = String(dataset.url || "");
      if (!urls.includes(current)) return;
      wx.previewImage({
        current,
        urls,
        fail: () => {
          if (this._active && this.data.reviewRenderVersion === revision && this.data.review)
            this.reportResourceError("图片暂时无法放大，请重试");
        },
      });
    },

    handleMediaError(event) {
      const dataset = renderedReviewDataset(this, event);
      if (!dataset) return;
      const url = String(dataset.url || "");
      if (url) {
        this.setData({ failedImages: { ...this.data.failedImages, [url]: true } });
        return;
      }
      const kind = String(dataset.mediaKind || "").trim();
      if (kind === "hero" && this.data.review && this.data.review.heroImageUrl) {
        this.setData({
          review: { ...this.data.review, heroImageUrl: "" },
          resourceErrorMessage: "回顾封面暂不可用，已切换为文字内容。",
        });
        return;
      }
      this.reportResourceError("媒体资源加载失败，请稍后重试");
    },

    retryMedia(event) {
      const dataset = renderedReviewDataset(this, event);
      if (!dataset) return;
      const url = String(dataset.url || "");
      if (!url || !this.data.failedImages[url]) return;
      const failedImages = { ...this.data.failedImages };
      delete failedImages[url];
      this.setData({ failedImages });
    },

    reportResourceError(message, blockId = "") {
      if (!this._active) return;
      if (blockId)
        this.setData({ resourceErrors: { ...this.data.resourceErrors, [blockId]: message } });
      else this.setData({ resourceErrorMessage: message });
    },

    onShareAppMessage() {
      const review = this.data.review;
      return {
        title: (review && review.instanceTitle) || "享玩 AI 活动回顾",
        path: this._instanceId
          ? `/pages/activity-review/index?instance_id=${encodeURIComponent(this._instanceId)}`
          : "/pages/past-activities/index",
      };
    },
  };
}

module.exports = { createActivityReviewPageDefinition, currentApiBaseUrl };
