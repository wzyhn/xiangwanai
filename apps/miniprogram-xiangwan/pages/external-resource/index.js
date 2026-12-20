"use strict";

const {
  canonicalUUID,
  isValidReviewVideoChannel: validVideoChannel,
  xiangwanApi,
} = require("../../services/xiangwan-api");
const { getUserMessage } = require("../../utils/errors");

function normalizeResolvedExternalUrl(value) {
  const raw = String(value || "").trim();
  if (raw.length > 4096 || /%(?:00|0a|0d)/i.test(raw) || !/^https:\/\/[^\s]+$/.test(raw)) {
    return "";
  }
  return raw;
}

function resolveExternalResourceUrl(review, blockId) {
  const block = resolveExternalResourceBlock(review, blockId);
  return block ? normalizeResolvedExternalUrl(block.external_url) : "";
}

function resolveExternalResourceBlock(review, blockId) {
  const matches = [];
  const documents = Array.isArray(review && review.documents) ? review.documents : [];
  for (const document of documents) {
    const blocks = Array.isArray(document && document.blocks) ? document.blocks : [];
    for (const block of blocks) {
      if (
        String((block && block.block_id) || "")
          .trim()
          .toLowerCase() !== blockId
      )
        continue;
      matches.push(block);
    }
  }
  if (matches.length !== 1) return null;
  const block = matches[0];
  if (
    String(block.type || "").trim() !== "link" ||
    String(block.availability || "").trim() !== "available"
  ) {
    return null;
  }
  return block;
}

function createExternalResourcePageDefinition(api = xiangwanApi) {
  return {
    data: {
      url: "",
      webViewVersion: 0,
      videoChannel: null,
      loading: true,
      errorMessage: "",
      canRetry: false,
      returnLabel: "浏览往期活动",
      resourceLabel: "活动资料",
    },

    onLoad(options = {}) {
      this._active = true;
      this._context = null;
      try {
        const workId = options.work_id ? canonicalUUID(options.work_id, "作品") : "";
        if (workId && (options.instance_id || options.session_id))
          throw new Error("ambiguous context");
        const instanceId = workId ? "" : canonicalUUID(options.instance_id, "活动期次");
        const sessionId = options.session_id ? canonicalUUID(options.session_id, "活动场次") : "";
        const blockId = canonicalUUID(options.block_id, "外部资源");
        this._context = { workId, instanceId, sessionId, blockId };
      } catch (_) {
        this.setData({
          loading: false,
          errorMessage: "资料链接已失效，请从原页面重新打开",
        });
        return;
      }
      this.setData({
        canRetry: true,
        returnLabel: this._context.workId ? "返回作品详情" : "返回活动回顾",
      });
      this._skipShowRefresh = true;
      void this.loadResource();
    },

    onShow() {
      this._active = true;
      if (this._skipShowRefresh) {
        this._skipShowRefresh = false;
        return;
      }
      if (this._context) void this.loadResource();
    },

    onHide() {
      this._active = false;
      this._skipShowRefresh = false;
      this._requestVersion = Number(this._requestVersion || 0) + 1;
      if (this._context) this.setData({ url: "", videoChannel: null, loading: true });
    },

    onUnload() {
      this.onHide();
    },

    async loadResource() {
      if (!this._active || !this._context) return;
      const { workId, instanceId, sessionId, blockId } = this._context;
      const version = Number(this._requestVersion || 0) + 1;
      this._requestVersion = version;
      this.setData({ url: "", videoChannel: null, loading: true, errorMessage: "" });
      try {
        const review = workId
          ? await api.getPublicWork(workId)
          : await api.getPublicReview(instanceId, sessionId);
        if (!this._active || version !== this._requestVersion) return;
        const block = resolveExternalResourceBlock(review, blockId);
        if (block) this.setData({ resourceLabel: String(block.label || "").trim() || "活动资料" });
        if (block && validVideoChannel(block.video_channel) && !block.external_url) {
          this.setData({ videoChannel: { ...block.video_channel } });
          return;
        }
        const url =
          block && !block.video_channel ? normalizeResolvedExternalUrl(block.external_url) : "";
        this.setData(
          url ? { url, webViewVersion: version } : { errorMessage: "外部资源链接无效或已失效" },
        );
      } catch (error) {
        if (this._active && version === this._requestVersion) {
          this.setData({
            errorMessage: getUserMessage(error, "外部资源链接无效或已失效"),
          });
        }
      } finally {
        if (this._active && version === this._requestVersion) {
          this.setData({ loading: false });
        }
      }
    },

    retry() {
      void this.loadResource();
    },

    returnToSource() {
      if (typeof wx === "undefined") return;
      if (!this._context) {
        if (wx.switchTab) wx.switchTab({ url: "/pages/past-activities/index" });
        return;
      }
      const { workId, instanceId } = this._context;
      const route = workId ? "pages/work-detail/index" : "pages/activity-review/index";
      const parameter = workId ? "work_id" : "instance_id";
      const id = workId || instanceId;
      const redirect = () => {
        if (wx.redirectTo)
          wx.redirectTo({ url: `/${route}?${parameter}=${encodeURIComponent(id)}` });
      };
      const pages = typeof getCurrentPages === "function" ? getCurrentPages() : [];
      const previous = pages[pages.length - 2];
      if (previous?.route === route && previous.options?.[parameter] === id && wx.navigateBack)
        wx.navigateBack({ delta: 1, fail: redirect });
      else redirect();
    },

    handleWebViewError(event) {
      const version = Number(event?.currentTarget?.dataset?.version);
      if (!this._active || !this.data.url || version !== this.data.webViewVersion) return;
      this.setData({
        url: "",
        errorMessage: `资料页面暂时无法打开，请重试或${this.data.returnLabel}`,
      });
    },

    openVideoChannel() {
      const channel = this.data.videoChannel;
      if (
        !this._active ||
        this.data.loading ||
        this.data.errorMessage ||
        !validVideoChannel(channel)
      )
        return;
      const version = this._requestVersion;
      if (typeof wx === "undefined" || typeof wx.openChannelsActivity !== "function") {
        this.setData({ errorMessage: "当前微信版本暂不支持视频号回顾，请更新微信后重新打开" });
        return;
      }
      wx.openChannelsActivity({
        finderUserName: channel.finder_user_name,
        feedId: channel.feed_id,
        fail: () => {
          if (this._active && version === this._requestVersion)
            this.setData({ errorMessage: "视频号回顾暂时无法打开，请重新核验后重试" });
        },
      });
    },
  };
}

if (typeof Page === "function") Page(createExternalResourcePageDefinition());

module.exports = { createExternalResourcePageDefinition, resolveExternalResourceUrl };
