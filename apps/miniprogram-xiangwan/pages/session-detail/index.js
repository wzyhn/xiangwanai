"use strict";
const {
  isCurrentGroupJoinImageEvent,
  showPageToast,
  measureGroupJoinBody,
} = require("../../utils/tdesign-feedback");
const {
  loadPreparation,
  buildPreparedDraft,
  assertBinding,
  binding,
  hasPendingQuestionnaire,
} = require("../../features/registration/preparation");

const { projectSessionDetail } = require("../../features/catalog/model");
const { canonicalUUID, xiangwanApi } = require("../../services/xiangwan-api");
const { groupJoinImageForRegistration } = require("../../features/orders/result");
const { getUserMessage } = require("../../utils/errors");

function resolveApp() {
  if (typeof getApp !== "function") return null;
  try {
    return getApp();
  } catch (_error) {
    return null;
  }
}

function currentApiBaseUrl() {
  const app = resolveApp();
  return String((app && app.globalData && app.globalData.apiBaseUrl) || "").trim();
}

function renderedDetailDataset(page, event) {
  const dataset = event?.currentTarget?.dataset;
  return page._active && dataset && Number(dataset.revision) === page.data.detailRenderVersion
    ? dataset
    : null;
}

function contentImageTarget(page, event) {
  const dataset = renderedDetailDataset(page, event);
  const detail = page.data.detail;
  if (!dataset || !Array.isArray(detail?.contentBlocks)) return null;
  const blockIndex = Number(dataset.blockIndex);
  const block = detail.contentBlocks[blockIndex];
  if (!Number.isSafeInteger(blockIndex) || block?.type !== "image") return null;

  const grouped = Array.isArray(block.images);
  const images = grouped ? block.images : [block];
  const imageIndex = grouped ? Number(dataset.imageIndex) : 0;
  const image = images[imageIndex];
  if (!Number.isSafeInteger(imageIndex) || !image?.imageUrl || dataset.imageUrl !== image.imageUrl)
    return null;

  return { detail, block, blockIndex, grouped, images, imageIndex, image };
}

function setContentImageFailure(page, event, failed) {
  const target = contentImageTarget(page, event);
  if (!target) return;
  const { detail, block, blockIndex, grouped, images, imageIndex } = target;
  const contentBlocks = detail.contentBlocks.slice();
  contentBlocks[blockIndex] = grouped
    ? {
        ...block,
        images: images.map((item, position) =>
          position === imageIndex ? { ...item, failed } : item,
        ),
      }
    : { ...block, failed };
  page.setData({ detail: { ...detail, contentBlocks } });
}

function createSessionDetailPageDefinition(api = xiangwanApi) {
  return {
    data: {
      loading: true,
      errorMessage: "",
      detail: null,
      detailRenderVersion: 0,
      detailCoverFailed: false,
      selectedLeader: null,
      leaderAvatarVersion: 0,
      leaderBodyHeight: 0,
      statusRefreshing: false,
      statusErrorMessage: "",
      registrationStarting: false,
      favoriteSaving: false,
      favoriteSaved: false,
      favoriteMessage: "",
      favoriteError: "",
      alreadyRegistered: false,
      currentRegistrationId: "",
      currentRegistrationState: "",
      groupJoinImageHeight: 0,
      groupJoinImageVersion: 0,
      groupJoinBodyHeight: 0,
      groupJoinVisible: false,
      groupJoinLoading: false,
      groupJoinError: "",
      groupJoinImageUrl: "",
      groupJoinHint: "",
      groupJoinOrderId: "",
      groupJoinImageFailed: false,
    },

    onLoad(options = {}) {
      this._active = true;
      try {
        this._sessionId = canonicalUUID(options.session_id, "活动场次");
      } catch (error) {
        this.setData({ loading: false, errorMessage: getUserMessage(error, "活动链接无效") });
        return;
      }
      this._skipNextShowRefresh = true;
      void this.loadDetail();
    },

    onShow() {
      this._active = true;
      if (this._skipNextShowRefresh) {
        this._skipNextShowRefresh = false;
        return;
      }
      if (this._sessionId) void this.loadDetail();
    },

    onHide() {
      this._active = false;
      this._requestVersion = Number(this._requestVersion || 0) + 1;
      this._favoriteVersion = Number(this._favoriteVersion || 0) + 1;
      this._favoriteMutation = false;
      this.clearStatusRefreshTimer();
      this.closeGroupJoin();
      this._registrationOwner = null;
      this._registrationAttempt = null;
      this.setData({
        favoriteSaving: false,
        registrationStarting: false,
        selectedLeader: null,
        alreadyRegistered: false,
        currentRegistrationId: "",
        currentRegistrationState: "",
        groupJoinOrderId: "",
        groupJoinImageUrl: "",
        groupJoinHint: "",
      });
    },

    onUnload() {
      this.onHide();
      this._active = false;
      this._leaderLayoutVersion = Number(this._leaderLayoutVersion || 0) + 1;
      this._requestVersion = Number(this._requestVersion || 0) + 1;
      this._favoriteVersion = Number(this._favoriteVersion || 0) + 1;
      this._favoriteMutation = false;
      this.clearStatusRefreshTimer();
    },

    onPullDownRefresh() {
      if (!this._sessionId) {
        if (typeof wx !== "undefined" && typeof wx.stopPullDownRefresh === "function") {
          wx.stopPullDownRefresh();
        }
        return Promise.resolve();
      }
      return this.loadDetail();
    },

    async loadDetail({ background = false } = {}) {
      const version = Number(this._requestVersion || 0) + 1;
      this._requestVersion = version;
      this.clearStatusRefreshTimer();
      this.closeGroupJoin();
      this._registrationOwner = null;
      this.setData({
        alreadyRegistered: false,
        currentRegistrationId: "",
        currentRegistrationState: "",
        groupJoinOrderId: "",
        groupJoinImageUrl: "",
        groupJoinHint: "",
        loading: !background,
        statusRefreshing: background,
        statusErrorMessage: "",
        errorMessage: "",
      });
      try {
        const [rawDetail, policies] = await Promise.all([
          api.getSessionDetail(this._sessionId),
          typeof api.getPublicPolicies === "function"
            ? api.getPublicPolicies().catch(() => null)
            : Promise.resolve(null),
        ]);
        let detail = projectSessionDetail(rawDetail, {
          apiBaseUrl: currentApiBaseUrl(),
          now: Date.now(),
          wechatPaymentAvailable: Boolean(
            policies &&
              policies.capabilities &&
              policies.capabilities.wechat_payment_available === true &&
              policies.capabilities.new_paid_registration_available !== false,
          ),
        });
        if (!this._active || version !== this._requestVersion) return;
        let existing = null;
        try {
          existing = await this.findCurrentRegistration(detail.sessionId, version);
        } catch (_error) {
          detail = {
            ...detail,
            ctaEnabled: false,
            registrationReady: false,
            ctaLabel: "报名状态待确认",
            registrationNotice: "暂时无法确认你的报名状态，请刷新后再试。",
          };
        }
        if (!this._active || version !== this._requestVersion) return;
        if (existing) {
          detail = {
            ...detail,
            ctaEnabled: false,
            registrationReady: false,
            ctaLabel: "已报名",
            registrationNotice: "你已报名本场活动，可在报名详情查看签到和状态。",
          };
        }
        this.setData({
          detail,
          detailRenderVersion: version,
          detailCoverFailed: false,
          selectedLeader: null,
          alreadyRegistered: Boolean(existing),
          currentRegistrationId: existing ? existing.registration_id : "",
          currentRegistrationState: existing ? String(existing.state || "") : "",
        });
        return detail;
      } catch (error) {
        if (this._active && version === this._requestVersion) {
          this.setData(
            background
              ? { statusErrorMessage: "活动状态更新失败，请刷新后再报名" }
              : { errorMessage: getUserMessage(error, "活动详情加载失败") },
          );
        }
      } finally {
        if (this._active && version === this._requestVersion) {
          this.setData({ loading: false, statusRefreshing: false });
          this.scheduleStatusRefresh(this.data.detail);
        }
        if (typeof wx !== "undefined" && typeof wx.stopPullDownRefresh === "function") {
          wx.stopPullDownRefresh();
        }
      }
    },

    clearStatusRefreshTimer() {
      if (this._statusRefreshTimer) {
        clearTimeout(this._statusRefreshTimer);
        this._statusRefreshTimer = null;
      }
    },

    scheduleStatusRefresh(detail) {
      this.clearStatusRefreshTimer();
      if (!detail || ["ended", "cancelled", "recurring_gap"].includes(detail.state)) return;
      const now = Date.now();
      const boundaries = [
        detail.registrationStartAt,
        detail.registrationEndAt,
        detail.sessionStartAt,
        detail.sessionEndAt,
      ]
        .map((value) => Date.parse(String(value || "")))
        .filter((value) => Number.isFinite(value) && value > now);
      if (!boundaries.length) return;
      // Device time is only a refresh hint. Bounded polling also works when
      // the device clock is wrong; only fresh server facts change the state.
      const delay = Math.max(1000, Math.min(60000, Math.min(...boundaries) - now + 250));
      this._statusRefreshTimer = setTimeout(() => {
        this._statusRefreshTimer = null;
        if (this._active) void this.loadDetail({ background: true });
      }, delay);
      // Node-based unit tests should not stay alive for a future activity
      // boundary; WeChat timers do not expose unref and keep normal behavior.
      if (typeof this._statusRefreshTimer.unref === "function") {
        this._statusRefreshTimer.unref();
      }
    },

    retry() {
      void this.loadDetail();
    },

    async findCurrentRegistration(sessionId, version) {
      const app = resolveApp();
      if (
        !api ||
        typeof api.getMyRegistrations !== "function" ||
        !app ||
        !app.weconqAuth ||
        typeof app.weconqAuth.hasValidSession !== "function"
      ) {
        return null;
      }
      let authenticated = false;
      try {
        authenticated = Boolean(app.weconqAuth.hasValidSession());
      } catch (_error) {
        return null;
      }
      if (!authenticated) return null;
      const owner = binding(app);
      assertBinding(app, owner);
      let cursor = "";
      const seenCursors = new Set();
      for (let pageNumber = 0; pageNumber < 20; pageNumber += 1) {
        const result = await api.getMyRegistrations({ state: "all", limit: 100, cursor });
        assertBinding(app, owner);
        if (!this._active || version !== this._requestVersion) return null;
        const items = Array.isArray(result && result.items) ? result.items : [];
        const existing = items.find(
          (item) =>
            item &&
            String(item.session_id || "") === String(sessionId || "") &&
            ["registered", "pending_payment", "refund_processing"].includes(
              String(item.state || ""),
            ),
        );
        if (existing) {
          canonicalUUID(existing.registration_id, "报名记录");
          this._registrationOwner = owner;
          return existing;
        }
        cursor = String((result && result.next_cursor) || "");
        if (cursor && seenCursors.has(cursor)) throw new Error("重复的报名分页游标");
        seenCursors.add(cursor);
        if (!cursor) return null;
      }
      throw new Error("报名状态分页不完整");
    },

    onDetailCoverError() {
      const detail = this.data.detail;
      if (!detail || !detail.coverImageUrl) return;
      this.setData({ detail: { ...detail, coverImageUrl: "" }, detailCoverFailed: true });
    },

    openLeader(event) {
      const { index: position, revision } = event?.currentTarget?.dataset || {};
      if (Number(revision) !== this.data.detailRenderVersion) return;
      const index = Number(position);
      const leaders = this.data.detail && this.data.detail.leaders;
      if (!Array.isArray(leaders) || !Number.isSafeInteger(index) || index < 0 || !leaders[index])
        return;
      const version = (this._leaderLayoutVersion = Number(this._leaderLayoutVersion || 0) + 1);
      this.setData(
        { selectedLeader: leaders[index], leaderAvatarVersion: version, leaderBodyHeight: 0 },
        () => {
          this.measureLeaderBody(version);
        },
      );
    },
    measureLeaderBody(version) {
      if (typeof wx === "undefined" || typeof wx.createSelectorQuery !== "function") return;
      const measure = () => {
        if (
          version !== this._leaderLayoutVersion ||
          !this.data.selectedLeader ||
          this._active === false
        )
          return;
        const query = wx.createSelectorQuery();
        query.select(".leader-modal-body-content").boundingClientRect();
        query.select(".leader-modal-header").boundingClientRect();
        query.exec((rects) => {
          if (
            version !== this._leaderLayoutVersion ||
            !this.data.selectedLeader ||
            this._active === false
          )
            return;
          const [content, header] = rects || [];
          if (!content || !header || !Number.isFinite(content.height)) return;
          const windowInfo =
            typeof wx.getWindowInfo === "function" ? wx.getWindowInfo() : wx.getSystemInfoSync();
          const ratio = windowInfo.windowWidth / 750;
          const safeBottom =
            Number.isFinite(windowInfo.screenHeight) && Number.isFinite(windowInfo.safeArea?.bottom)
              ? Math.max(0, windowInfo.screenHeight - windowInfo.safeArea.bottom)
              : 0;
          const padding = 32 * ratio + Math.max(16 * ratio, safeBottom);
          const available = windowInfo.windowHeight * 0.82 - header.height - padding;
          if (!Number.isFinite(available)) return;
          this.setData({
            leaderBodyHeight: Math.ceil(Math.min(content.height, Math.max(80, available))),
          });
        });
      };
      if (typeof wx.nextTick === "function") wx.nextTick(measure);
      else measure();
    },
    closeLeader() {
      this._leaderLayoutVersion = Number(this._leaderLayoutVersion || 0) + 1;
      this.setData({ selectedLeader: null, leaderBodyHeight: 0 });
    },
    onSelectedLeaderAvatarError(event) {
      const { revision, url } = event?.currentTarget?.dataset || {};
      const selectedLeader = this.data.selectedLeader;
      if (
        !url ||
        Number(revision) !== this._leaderLayoutVersion ||
        selectedLeader?.avatarUrl !== url
      )
        return;
      this.setData({ selectedLeader: { ...selectedLeader, avatarUrl: "" } });
    },
    ignoreLeaderTap() {},
    onLeaderAvatarError(event) {
      const detail = this.data.detail;
      const { index: position, revision, url } = event?.currentTarget?.dataset || {};
      if (Number(revision) !== this.data.detailRenderVersion || !url) return;
      const index = Number(position);
      if (!detail || !Array.isArray(detail.leaders)) return;
      const leader = detail.leaders[index];
      if (!Number.isSafeInteger(index) || leader?.avatarUrl !== url) return;
      const leaders = detail.leaders.slice();
      leaders[index] = { ...leader, avatarUrl: "" };
      this.setData({ detail: { ...detail, leaders } });
    },

    onContentBlockImageError(event) {
      setContentImageFailure(this, event, true);
    },

    retryContentImage(event) {
      setContentImageFailure(this, event, false);
    },

    previewContentImages(event) {
      const target = contentImageTarget(this, event);
      if (!target || target.image.failed || typeof wx === "undefined" || !wx.previewImage) return;
      const { detail, image, images } = target;
      wx.previewImage({
        current: image.imageUrl,
        urls: images
          .filter((entry) => entry.imageUrl && !entry.failed)
          .map((entry) => entry.imageUrl),
        fail: () => {
          if (this._active && this.data.detail === detail)
            showPageToast(this, { title: "图片暂时无法放大，请重试", icon: "none" });
        },
      });
    },

    copyContentLink(event) {
      const dataset = renderedDetailDataset(this, event);
      if (!dataset) return;
      const revision = this.data.detailRenderVersion;
      const block = this.data.detail?.contentBlocks?.[Number(dataset.blockIndex)];
      if (
        !block ||
        block.type !== "link" ||
        !block.url ||
        typeof wx === "undefined" ||
        !wx.setClipboardData
      )
        return;
      wx.setClipboardData({
        data: block.url,
        fail: () => {
          if (this._active && this.data.detailRenderVersion === revision)
            showPageToast(this, { title: "复制失败，请重试", icon: "none" });
        },
      });
    },

    onPreviousReviewImageError(event) {
      const detail = this.data.detail;
      const { instanceId, url } = renderedDetailDataset(this, event) || {};
      const review = detail && detail.previousReview;
      if (
        !review ||
        !instanceId ||
        review.instanceId !== instanceId ||
        !url ||
        !review.imageUrls.includes(url)
      )
        return;
      const imageUrls = review.imageUrls.filter((imageUrl) => imageUrl !== url);
      this.setData({
        detail: { ...detail, previousReview: { ...review, imageUrls } },
      });
    },

    openPreviousReview() {
      const review = this.data.detail && this.data.detail.previousReview;
      if (!review || !review.instanceId || typeof wx === "undefined" || !wx.navigateTo) return;
      wx.navigateTo({
        url: `/pages/activity-review/index?instance_id=${encodeURIComponent(review.instanceId)}`,
      });
    },

    openLocation() {
      const detail = this.data.detail;
      if (
        !detail ||
        !detail.canOpenLocation ||
        typeof wx === "undefined" ||
        typeof wx.openLocation !== "function"
      ) {
        return;
      }
      wx.openLocation({
        latitude: detail.latitude,
        longitude: detail.longitude,
        name: detail.venue || detail.title,
        address: detail.address,
        fail: () => {
          if (this._active && this.data.detail === detail)
            showPageToast(this, { title: "地图暂时无法打开，请稍后重试", icon: "none" });
        },
      });
    },

    copyLocationAddress() {
      const detail = this.data.detail;
      if (
        !this._active ||
        !detail ||
        detail.deliveryMode !== "offline" ||
        !detail.address ||
        typeof wx === "undefined" ||
        typeof wx.setClipboardData !== "function"
      )
        return;
      wx.setClipboardData({
        data: detail.address,
        fail: () => {
          if (this._active && this.data.detail === detail)
            showPageToast(this, { title: "地址未能复制，请重试", icon: "none" });
        },
      });
    },

    async startRegistration() {
      if (
        !this._active ||
        this.data.loading ||
        this.data.statusRefreshing ||
        this.data.registrationStarting ||
        !this.data.detail ||
        !this.data.detail.registrationReady ||
        this.data.alreadyRegistered
      )
        return;
      const attempt = {};
      this._registrationAttempt = attempt;
      this.setData({ registrationStarting: true });
      const pending = this.loadDetail({ background: true });
      const version = this._requestVersion;
      try {
        const detail = await pending;
        if (!detail || !this._active || version !== this._requestVersion) return;
        if (!detail.registrationReady) return;
        const app = resolveApp();
        if (!app || !app.ensureAuthenticated) throw new Error("登录服务暂不可用");
        const preparation = await loadPreparation(api, app, detail.sessionId);
        if (!this._active || version !== this._requestVersion) return;
        assertBinding(app, preparation.binding);
        let page = "registration";
        if (
          preparation.contactComplete &&
          preparation.answered &&
          !hasPendingQuestionnaire(app, detail.sessionId, preparation.binding)
        ) {
          const draft = buildPreparedDraft(preparation, api);
          if (!draft.ok) throw new Error("报名信息已变化，请重新进入");
          app.setRegistrationDraft(draft.value);
          page = "registration-confirm";
        }
        if (typeof wx !== "undefined" && typeof wx.navigateTo === "function")
          wx.navigateTo({
            url: `/pages/${page}/index?session_id=${encodeURIComponent(detail.sessionId)}`,
          });
      } catch (error) {
        if (this._active && version === this._requestVersion) {
          this.setData({ registrationError: getUserMessage(error, "报名信息读取失败，请重试") });
          if (this._active)
            showPageToast(this, {
              title: getUserMessage(error, "报名信息读取失败，请重试"),
              icon: "none",
            });
        }
      } finally {
        if (this._registrationAttempt === attempt) {
          this._registrationAttempt = null;
          if (this._active) this.setData({ registrationStarting: false });
        }
      }
    },

    async openGroupJoin() {
      if (
        !this._active ||
        this.data.groupJoinLoading ||
        this.data.currentRegistrationState !== "registered"
      )
        return;
      const id = this.data.currentRegistrationId;
      if (!id) return;
      const version = (this._groupVersion = (this._groupVersion || 0) + 1);
      this._groupImageRatio = 0;
      this.setData({
        groupJoinImageHeight: 0,
        groupJoinImageVersion: version,
        groupJoinBodyHeight: 0,
        groupJoinVisible: true,
        groupJoinLoading: true,
        groupJoinImageUrl: "",
        groupJoinHint: "",
        groupJoinImageFailed: false,
        groupJoinError: "",
      });
      try {
        const app = resolveApp();
        assertBinding(app, this._registrationOwner);
        const raw = await api.getMyRegistrationDetail(id);
        assertBinding(app, this._registrationOwner);
        const image = groupJoinImageForRegistration(raw, id, this._sessionId, currentApiBaseUrl());
        if (!this._active || version !== this._groupVersion) return;
        this.setData({
          groupJoinImageUrl: image,
          groupJoinHint: image
            ? String(raw.group_join_hint || "长按识别二维码进群，获取活动通知与参与指引。")
            : "",
          groupJoinOrderId: raw.registration.order
            ? canonicalUUID(raw.registration.order.order_id, "订单")
            : "",
          groupJoinError: image ? "" : "暂未配置进群二维码，请查看报名详情或联系活动负责人",
        });
      } catch (error) {
        if (this._active && version === this._groupVersion)
          this.setData({ groupJoinError: getUserMessage(error, "暂时无法核对进群信息，请重试") });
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
    groupImageLoaded(event) {
      if (isCurrentGroupJoinImageEvent(this, event)) measureGroupJoinBody(this, event);
    },
    groupImageError(event) {
      if (!isCurrentGroupJoinImageEvent(this, event)) return;
      this._groupImageRatio = 0;
      this.setData({ groupJoinImageFailed: true }, () => measureGroupJoinBody(this));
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
        assertBinding(getApp(), this._registrationOwner);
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
        !this.data.groupJoinVisible ||
        !this.data.groupJoinImageUrl ||
        typeof wx === "undefined" ||
        !wx.previewImage
      )
        return;
      try {
        assertBinding(resolveApp(), this._registrationOwner);
      } catch (_) {
        this.closeGroupJoin();
        return;
      }
      if (this.data.groupJoinImageFailed) return;
      wx.previewImage({
        current: this.data.groupJoinImageUrl,
        urls: [this.data.groupJoinImageUrl],
      });
    },
    openExistingRegistration() {
      const id = String(this.data.currentRegistrationId || "").trim();
      if (!this._active || !id || typeof wx === "undefined" || typeof wx.navigateTo !== "function")
        return;
      try {
        assertBinding(resolveApp(), this._registrationOwner);
      } catch (_) {
        this.closeGroupJoin();
        void this.loadDetail();
        return;
      }
      wx.navigateTo({
        url: `/pages/registration-detail/index?registration_id=${encodeURIComponent(id)}`,
      });
    },

    async favoriteSeries() {
      const detail = this.data.detail;
      if (!detail || !detail.seriesId || this.data.favoriteSaved || this._favoriteMutation) return;
      const app = resolveApp();
      if (!app || typeof app.ensureAuthenticated !== "function") {
        this.setData({ favoriteError: "登录服务暂时不可用", favoriteMessage: "" });
        return;
      }

      const version = Number(this._favoriteVersion || 0) + 1;
      this._favoriteVersion = version;
      this._favoriteMutation = true;
      this.setData({ favoriteSaving: true, favoriteError: "", favoriteMessage: "" });
      try {
        await Promise.resolve(app.runtimeReady || null);
        await app.ensureAuthenticated();
        if (!this._active || version !== this._favoriteVersion) return;
        await api.setSeriesFavorite(detail.seriesId, true);
        if (!this._active || version !== this._favoriteVersion) return;
        this.setData({ favoriteSaved: true, favoriteMessage: "已加入想去，可在“我的想去”中查看" });
      } catch (error) {
        if (this._active && version === this._favoriteVersion) {
          this.setData({ favoriteError: getUserMessage(error, "收藏失败，请稍后重试") });
        }
      } finally {
        if (version === this._favoriteVersion) {
          this._favoriteMutation = false;
          if (this._active) this.setData({ favoriteSaving: false });
        }
      }
    },

    onShareAppMessage() {
      const detail = this.data.detail;
      return {
        title: (detail && detail.title) || "享玩 AI 活动",
        path: detail
          ? `/pages/session-detail/index?session_id=${encodeURIComponent(detail.sessionId)}`
          : "/pages/index/index",
      };
    },
  };
}

if (typeof Page === "function") Page(createSessionDetailPageDefinition());

module.exports = { createSessionDetailPageDefinition };
