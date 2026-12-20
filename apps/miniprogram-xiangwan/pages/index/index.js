"use strict";

const { syncTabBar } = require("../../utils/tab-bar");

const { projectHomePage } = require("../../features/catalog/model");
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

const ACTIVITY_FILTERS = Object.freeze([{ value: "all", label: "全部活动" }]);
const AREA_FILTERS = Object.freeze([
  { value: "all", label: "全部区域" },
  { value: "heping", label: "和平区" },
  { value: "hexi", label: "河西区" },
  { value: "nankai", label: "南开区" },
  { value: "hebei", label: "河北区" },
  { value: "hedong", label: "河东区" },
  { value: "hongqiao", label: "红桥区" },
  { value: "dongli", label: "东丽区" },
  { value: "wuqing", label: "武清区" },
  { value: "binhai", label: "滨海" },
  { value: "online", label: "线上" },
]);
const TIME_FILTERS = Object.freeze([
  { value: "all", label: "全部时间" },
  { value: "this_week", label: "本周" },
  { value: "next_week", label: "下周" },
  { value: "local_date", label: "指定日期" },
]);

function filterLabel(options, value, fallback) {
  const current = options.find((option) => option.value === value);
  return current ? current.label : fallback;
}

function formatLocalDateLabel(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ""));
  return match ? `${Number(match[2])}月${Number(match[3])}日` : "指定日期";
}

function todayInShanghai(now = new Date()) {
  const current = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(current.getTime())) return "";
  return new Date(current.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function pickerLocalDate(value) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const timestamp = Array.isArray(value) ? Number(value[0]) : Number(value);
  if (!Number.isFinite(timestamp)) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  // 日历的时间戳都是 +08:00 日界(min/max/选中值都按 T00:00:00+08:00 构造);
  // 必须按上海时区解包,否则非 UTC+8 设备上会偏一天。
  return new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function selectedValue(event) {
  const detailValue = event && event.detail && event.detail.value;
  if (detailValue !== undefined && detailValue !== null) return detailValue;
  return event && event.currentTarget && event.currentTarget.dataset
    ? event.currentTarget.dataset.value
    : "";
}

function createHomePageDefinition(api = xiangwanApi) {
  const today = todayInShanghai();
  const calendarMinDate = new Date(`${today}T00:00:00+08:00`).getTime();
  return {
    data: {
      activityFilters: ACTIVITY_FILTERS,
      activityTypesLoading: false,
      activityTypesError: "",
      areaFilters: AREA_FILTERS,
      timeFilters: TIME_FILTERS,
      filter: {
        activityType: "all",
        area: "all",
        timeWindow: "all",
        localDate: "",
        quickTags: [],
        limit: 20,
      },
      activityFilterLabel: "全部",
      areaFilterLabel: "全部",
      timeFilterLabel: "全部时间",
      today,
      calendarVisible: false,
      calendarValue: calendarMinDate,
      calendarMinDate,
      calendarMaxDate: calendarMinDate + 366 * 24 * 60 * 60 * 1000,
      communityName: "",
      brandIntro: "",
      heroMode: "text",
      heroEyebrow: "",
      heroSubtitle: "",
      heroImageUrl: "",
      heroImageAlt: "",
      heroImageFailed: false,
      quickTags: [],
      cards: [],
      openCount: null,
      nextCursor: "",
      loading: true,
      loadingMore: false,
      loadMoreError: "",
      errorMessage: "",
      emptyMessage: "",
    },

    onLoad() {
      this._active = true;
      void this.loadHome(false);
    },

    onShow() {
      this._active = true;
      syncTabBar(this, "pages/index/index");
      if (this._refreshOnShow) {
        this._refreshOnShow = false;
        void this.loadHome(false, { preserveWindow: true });
      }
    },

    onHide() {
      this._active = false;
      this._refreshOnShow = true;
      this._requestVersion = Number(this._requestVersion || 0) + 1;
      this._typeReadVersion = Number(this._typeReadVersion || 0) + 1;
      this.setData({ activityTypesLoading: false });
      this.closeFilterMenu();
      this.setData({ calendarVisible: false });
    },

    closeFilterMenu() {
      for (const id of ["activity-filter", "area-filter", "time-filter"]) {
        const item = typeof this.selectComponent === "function" && this.selectComponent("#" + id);
        if (item && typeof item.closeDropdown === "function") item.closeDropdown();
      }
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
          { value: "all", label: "全部活动" },
          ...types.map((item) => ({ value: item.code, label: item.name })),
        ];
        const selected = activityFilters.find(
          (item) => item.value === this.data.filter.activityType,
        );
        const typeNames = new Map(types.map((item) => [item.code, item.name]));
        this.setData({
          activityFilters,
          cards: this.data.cards.map((card) => ({
            ...card,
            activityType: typeNames.get(card.activityTypeCode) || card.activityType,
          })),
          activityTypesError: "",
          activityFilterLabel: selected ? selected.label : "全部活动",
          "filter.activityType": selected ? selected.value : "all",
        });
        if (!selected) {
          this.closeFilterMenu();
          await this.loadHome(false, { refreshTypes: false });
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
      return this.loadHome(false, { preserveWindow: true });
    },

    onReachBottom() {
      if (this.data.nextCursor && !this.data.loadingMore && !this.data.loadMoreError) {
        void this.loadHome(true);
      }
    },

    async loadHome(append, options = {}) {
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
        options.preserveWindow && this._loadedFilterKey === filterKey ? this.data.cards.length : 0;
      if (!append) {
        // Metadata has its own owner: an appended page must not discard a
        // pending catalogue, while a replacement query invalidates old reads.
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
      const filter = {
        ...this.data.filter,
        cursor: append ? this.data.nextCursor : "",
      };
      try {
        if (!append && options.refreshTypes !== false) void this.refreshActivityTypes();

        const response = await readActivityPage(
          (query) => api.getHomeSessions(query, { hydrateTypes: false }),
          filter,
          "cards",
          retainedCount,
          isCurrent,
        );
        if (!isCurrent()) return;
        const page = projectHomePage(response, {
          apiBaseUrl: currentApiBaseUrl(),
          now: Date.now(),
        });
        const cards = (append ? mergeCardsBySession(this.data.cards, page.cards) : page.cards).map(
          (card) => ({
            ...card,
            activityType: filterLabel(
              this.data.activityFilters,
              card.activityTypeCode,
              card.activityType,
            ),
          }),
        );
        this._loadedFilterKey = filterKey;
        this.setData({
          communityName: page.communityName,
          brandIntro: page.brandIntro,
          heroMode: page.heroMode,
          heroEyebrow: page.heroEyebrow,
          heroSubtitle: page.heroSubtitle,
          heroImageUrl: page.heroImageUrl,
          heroImageAlt: page.heroImageAlt,
          heroImageFailed: false,
          openCount: page.openCount,
          quickTags: page.quickTags.map((tag) => ({
            ...tag,
            selected: this.data.filter.quickTags.includes(tag.code),
          })),
          cards,
          nextCursor: page.nextCursor,
          emptyMessage: cards.length ? "" : "暂时没有符合条件的活动",
        });
      } catch (error) {
        if (!isCurrent()) return;
        if (append && Number(error && error.statusCode) === 409) {
          return this.loadHome(false, { preserveWindow: true });
        }
        this.setData({
          [append ? "loadMoreError" : "errorMessage"]: getUserMessage(
            error,
            "活动列表加载失败，请稍后重试",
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
      this.updateFilter("activityType", selectedValue(event));
    },

    selectArea(event) {
      this.updateFilter("area", selectedValue(event));
    },

    selectTime(event) {
      const value = selectedValue(event);
      if (value === "local_date") {
        // 打开日历时同步收起筛选菜单:取消选择后菜单不应停留在展开态。
        this.openDatePicker();
        return;
      }
      this.updateFilter("timeWindow", value);
    },

    selectLocalDate(event) {
      const rawValue = event && event.detail ? event.detail.value : "";
      const localDate = pickerLocalDate(rawValue);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate)) return;
      if (
        this.data.filter.timeWindow === "local_date" &&
        this.data.filter.localDate === localDate
      ) {
        this.closeFilterMenu();
        this.setData({ calendarVisible: false });
        return;
      }
      this.setData({
        "filter.timeWindow": "local_date",
        "filter.localDate": localDate,
        timeFilterLabel: formatLocalDateLabel(localDate),
        timeFilters: TIME_FILTERS.map((option) =>
          option.value === "local_date"
            ? { ...option, label: formatLocalDateLabel(localDate) }
            : option,
        ),
        calendarVisible: false,
        calendarValue: new Date(`${localDate}T00:00:00+08:00`).getTime(),
      });
      void this.loadHome(false);
    },

    closeDatePicker() {
      this.setData({ calendarVisible: false });
    },

    openDatePicker() {
      this.closeFilterMenu();
      this.setData({ calendarVisible: true });
    },

    toggleQuickTag(event) {
      const code = String(event.currentTarget.dataset.code || "").trim();
      if (!code) return;
      const selected = new Set(this.data.filter.quickTags);
      if (selected.has(code)) selected.delete(code);
      else if (selected.size < 5) selected.add(code);
      this.setData({
        "filter.quickTags": [...selected],
        quickTags: this.data.quickTags.map((tag) => ({ ...tag, selected: selected.has(tag.code) })),
      });
      void this.loadHome(false);
    },

    resetFilters() {
      this.closeFilterMenu();
      this.setData({
        filter: {
          activityType: "all",
          area: "all",
          timeWindow: "all",
          localDate: "",
          quickTags: [],
          limit: 20,
        },
        activityFilterLabel: "全部",
        areaFilterLabel: "全部",
        timeFilterLabel: "全部时间",
        timeFilters: TIME_FILTERS,
        calendarVisible: false,
        quickTags: this.data.quickTags.map((tag) => ({ ...tag, selected: false })),
      });
      return this.loadHome(false);
    },

    clearQuickTags() {
      if (!this.data.filter.quickTags.length) return;
      this.setData({
        "filter.quickTags": [],
        quickTags: this.data.quickTags.map((tag) => ({ ...tag, selected: false })),
      });
      void this.loadHome(false);
    },

    updateFilter(key, value) {
      const normalized = String(value || "").trim();
      if (!normalized) return;
      if (this.data.filter[key] === normalized) {
        this.closeFilterMenu();
        return;
      }
      const changes = {
        [`filter.${key}`]: normalized,
      };
      if (key === "activityType") {
        changes.activityFilterLabel = filterLabel(this.data.activityFilters, normalized, "全部");
      } else if (key === "area") {
        changes.areaFilterLabel = filterLabel(AREA_FILTERS, normalized, "全部");
      } else if (key === "timeWindow") {
        changes["filter.localDate"] = "";
        changes.timeFilterLabel = filterLabel(TIME_FILTERS, normalized, "全部时间");
      }
      this.setData(changes);
      void this.loadHome(false);
    },

    retryMore() {
      return this.loadHome(true);
    },

    retry() {
      void this.loadHome(false, { preserveWindow: true });
    },

    openPeople() {
      if (typeof wx === "undefined" || typeof wx.navigateTo !== "function") return;
      wx.navigateTo({ url: "/pages/people/index" });
    },

    onHeroImageError(event) {
      const { url } = event.currentTarget.dataset;
      if (!url || url !== this.data.heroImageUrl) return;
      this.setData({ heroImageFailed: true });
    },

    onCoverImageError(event) {
      const { sessionId, url } = event.currentTarget.dataset;
      if (!sessionId || !url) return;
      const index = this.data.cards.findIndex((card) => card.sessionId === sessionId);
      if (index < 0 || this.data.cards[index].coverImageUrl !== url) return;
      this.setData({ [`cards[${index}].coverImageUrl`]: "" });
    },

    openDetail(event) {
      const sessionId = String(event.currentTarget.dataset.sessionId || "").trim();
      if (!sessionId || typeof wx === "undefined" || typeof wx.navigateTo !== "function") return;
      wx.navigateTo({
        url: `/pages/session-detail/index?session_id=${encodeURIComponent(sessionId)}`,
      });
    },

    onSocialAvatarError(event) {
      const { sessionId, kind, url } = event.currentTarget.dataset;
      if (!["participantAvatars", "favoriteAvatars"].includes(kind)) return;
      const cards = this.data.cards.map((card) =>
        card.sessionId === sessionId
          ? { ...card, [kind]: card[kind].filter((avatar) => avatar !== url) }
          : card,
      );
      this.setData({ cards });
    },

    onShareAppMessage() {
      return { title: this.data.communityName || "享玩 AI", path: "/pages/index/index" };
    },
  };
}

function mergeCardsBySession(current, incoming) {
  const seen = new Set();
  return [
    ...(Array.isArray(current) ? current : []),
    ...(Array.isArray(incoming) ? incoming : []),
  ].filter((card) => {
    const id = String((card && card.sessionId) || "");
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

if (typeof Page === "function") Page(createHomePageDefinition());

module.exports = {
  createHomePageDefinition,
  filterLabel,
  formatLocalDateLabel,
  mergeCardsBySession,
  pickerLocalDate,
  todayInShanghai,
};
