"use strict";

const { xiangwanApi } = require("../../services/xiangwan-api");
const {
  findManualContactPolicy,
  findCancellationPolicy,
  findPublishedPolicyVersion,
} = require("../../features/registration/model");
const { getUserMessage } = require("../../utils/errors");

const WECHAT_PRIVACY_SECTION = { section: "privacy", title: "微信隐私指引" };
const ACTIVITY_SECTIONS = [
  { section: "contact", title: "报名资料" },
  { section: "cancellation", title: "取消与退款" },
  { section: "checkin", title: "签到说明" },
];
const MANAGED_SECTIONS = [
  { kind: "privacy", section: "app_privacy", title: "享玩 AI 隐私政策" },
  {
    kind: "user_agreement",
    section: "user_agreement",
    title: "用户协议",
    unpublished: "用户协议尚未发布。",
  },
  {
    kind: "customer_service",
    section: "customer_service",
    title: "客服与联系方式",
    unpublished: "客服与联系方式尚未发布。",
  },
  { kind: "external_links", section: "external_links", title: "外部链接说明" },
];

function findManagedPolicy(policies, kind) {
  const version = findPublishedPolicyVersion(policies, kind);
  if (!version || !Array.isArray(policies.policy_texts)) return null;
  const policy = policies.policy_texts.find(
    (item) =>
      item &&
      item.kind === kind &&
      item.version === version &&
      typeof item.content === "string" &&
      item.content.trim(),
  );
  return policy ? { version, content: policy.content } : null;
}

function createPoliciesPageDefinition(api = xiangwanApi) {
  return {
    data: {
      loading: true,
      errorMessage: "",
      privacyError: "",
      contactVersion: "",
      contactText: "",
      cancellationVersion: "",
      cancellationText: "",
      cancellationSupplementOnly: false,
      managedPolicies: [],
      sectionLinks: [],
    },
    onLoad(options = {}) {
      this._active = true;
      this._focusSection = typeof options.section === "string" ? options.section : "";
      void this.loadPolicies();
    },
    onUnload() {
      this._active = false;
      this._readVersion = (this._readVersion || 0) + 1;
    },
    async loadPolicies() {
      if (!this._active) return;
      const version = (this._readVersion = (this._readVersion || 0) + 1);
      const isCurrent = () => this._active && version === this._readVersion;
      this.setData({ loading: true, errorMessage: "" });
      try {
        const policies = await api.getPublicPolicies();
        if (!isCurrent()) return;
        const contact =
          findManualContactPolicy(policies) || findManagedPolicy(policies, "manual_contact");
        const activeCancellation = findCancellationPolicy(policies);
        const cancellation = activeCancellation || findManagedPolicy(policies, "cancellation");
        const managedPolicies = MANAGED_SECTIONS.flatMap(
          ({ kind, section, title, unpublished }) => {
            const policy = findManagedPolicy(policies, kind);
            if (policy) return [{ section, title, ...policy }];
            return unpublished ? [{ section, title, content: unpublished }] : [];
          },
        );
        const sectionLinks = [
          WECHAT_PRIVACY_SECTION,
          ...managedPolicies.map(({ section, title }) => ({ section, title })),
          ...ACTIVITY_SECTIONS,
        ];
        this.setData({
          contactVersion: contact ? contact.version : "",
          contactText: contact ? contact.content : "联系人政策尚未发布，请联系活动方。",
          cancellationVersion: cancellation ? cancellation.version : "",
          cancellationText: cancellation
            ? cancellation.content
            : "付费报名取消与退款规则尚未发布，请联系活动方。",
          cancellationSupplementOnly: Boolean(cancellation && !activeCancellation),
          managedPolicies,
          sectionLinks,
        });
      } catch (error) {
        if (isCurrent())
          this.setData({ errorMessage: getUserMessage(error, "政策加载失败，请重试") });
      } finally {
        if (isCurrent()) {
          this.setData({ loading: false }, () => {
            if (!isCurrent() || !this._focusSection || this.data.errorMessage) return;
            const scroll = () => {
              if (!isCurrent()) return;
              this.scrollToSection(this._focusSection);
              this._focusSection = "";
            };
            if (typeof wx !== "undefined" && typeof wx.nextTick === "function") wx.nextTick(scroll);
            else scroll();
          });
        }
      }
    },
    scrollToSection(section) {
      if (
        !this._active ||
        this.data.loading ||
        !this.data.sectionLinks.some((link) => link.section === section)
      )
        return;
      if (typeof wx !== "undefined" && typeof wx.pageScrollTo === "function")
        wx.pageScrollTo({ selector: `#policy-${section}`, duration: 240 });
    },
    jumpToSection(event) {
      this.scrollToSection(event.currentTarget.dataset.section);
    },
    openPrivacyContract() {
      if (!this._active) return;
      const attempt = (this._privacyAttempt = (this._privacyAttempt || 0) + 1);
      this.setData({ privacyError: "" });
      const reportFailure = (message) => {
        if (!this._active || attempt !== this._privacyAttempt) return;
        this.setData({ privacyError: message }, () => {
          const revealError = () => {
            if (
              !this._active ||
              attempt !== this._privacyAttempt ||
              this.data.privacyError !== message
            )
              return;
            if (typeof wx !== "undefined" && typeof wx.pageScrollTo === "function")
              wx.pageScrollTo({ selector: "#policy-privacy-error", duration: 240 });
          };
          if (typeof wx !== "undefined" && typeof wx.nextTick === "function")
            wx.nextTick(revealError);
          else revealError();
        });
      };
      if (typeof wx === "undefined" || typeof wx.openPrivacyContract !== "function") {
        reportFailure("当前微信版本暂不支持打开隐私指引，请更新微信。");
        return;
      }
      wx.openPrivacyContract({
        fail: () => {
          reportFailure("隐私指引打开失败，请稍后重试。");
        },
      });
    },
    goBack() {
      if (typeof wx === "undefined") return;
      const returnToMy = () => {
        if (this._active && typeof wx.switchTab === "function")
          wx.switchTab({ url: "/pages/my/index" });
      };
      if (typeof wx.navigateBack !== "function") {
        returnToMy();
        return;
      }
      wx.navigateBack({ delta: 1, fail: returnToMy });
    },
  };
}

if (typeof Page === "function") Page(createPoliciesPageDefinition());
module.exports = { createPoliciesPageDefinition };
