"use strict";

const { canonicalUUID, xiangwanApi } = require("../../services/xiangwan-api");
const { projectCouponsPage } = require("../../features/coupons/model");
const {
  loadPreparation,
  buildPreparedDraft,
  binding,
  assertBinding,
  hasPendingQuestionnaire,
} = require("../../features/registration/preparation");
const { getUserMessage, isUnknownWriteResult } = require("../../utils/errors");
const { formatDateTime, formatSessionRange, formatCurrency } = require("../../utils/format");
const {
  activityNoticeForDetail,
  activityNoticeVersionForDetail,
} = require("../../features/registration/model");

function resolveApp() {
  try {
    return typeof getApp === "function" ? getApp() : null;
  } catch (_) {
    return null;
  }
}
function optionalSessionId(value) {
  try {
    return canonicalUUID(value, "活动场次");
  } catch (_) {
    return "";
  }
}
function registrationConflictReason(error) {
  if (Number(error && error.statusCode) !== 409) return "";
  const reason = String((error && error.body && error.body.data && error.body.data.reason) || "");
  return [
    "registration_facts_changed",
    "registration_coupon_unavailable",
    "registration_already_open",
    "idempotency_key_conflict",
  ].includes(reason)
    ? reason
    : "unknown_conflict";
}
function couponAppliesToDraft(c, p) {
  if (
    !c ||
    !c.usable ||
    c.state !== "available" ||
    c.correctionRequired ||
    c.minimumOrderCents > p.priceCents ||
    c.faceValueCents > p.priceCents ||
    p.priceCents <= 0
  )
    return false;
  const a = c.applicability || {};
  return a.scopeType === "series"
    ? a.seriesId === p.seriesId
    : a.scopeType === "activity_type" && a.activityType === p.activityTypeCode;
}
function financialFacts(quote) {
  return JSON.stringify([
    quote.original_price_cents,
    quote.discount_cents,
    quote.payable_cents,
    quote.coupon_id,
  ]);
}
function createRegistrationConfirmPageDefinition(api = xiangwanApi) {
  return {
    data: {
      draft: null,
      invalidMessage: "",
      submitMessage: "",
      submitting: false,
      submitted: false,
      conflicted: false,
      conflictAction: "",
      loading: true,
      quoteLoading: false,
      quoteError: "",
      quote: null,
      coupons: [],
      selectedCouponId: "",
      couponLoading: false,
      couponMessage: "",
      couponNotice: "",
      couponExpanded: false,
      noticeAcknowledged: false,
      noticeExpanded: false,
      writeUnknown: false,
    },
    onLoad(options = {}) {
      this._active = true;
      const app = resolveApp();
      const draft = app && app.getRegistrationDraft && app.getRegistrationDraft();
      this._sessionId =
        optionalSessionId(options.session_id) || optionalSessionId(draft && draft.sessionId);
      if (
        !draft ||
        !draft.payload ||
        !draft.idempotencyKey ||
        !this._sessionId ||
        this._sessionId !== optionalSessionId(draft.sessionId)
      ) {
        this.setData({ loading: false, invalidMessage: "报名草稿已失效，请返回活动详情重新进入" });
        return;
      }
      this._draft = draft;
      this._binding = binding(app);
      this._skipShow = true;
      this.setData({
        writeUnknown: draft.submissionStarted === true,
        selectedCouponId: draft.payload.coupon_id || "",
      });
      void this.refreshPreparation();
    },
    onShow() {
      this._active = true;
      if (this._skipShow) {
        this._skipShow = false;
        return;
      }
      if (!this._submitPromise && this.data.submitting) this.setData({ submitting: false });
      if (this._binding && this.scrubChangedOwner()) return;
      if (this._completed) {
        this.openResult(this._completed);
        return;
      }
      if (this._draft && !this._submitPromise) void this.refreshPreparation();
    },
    onHide() {
      this._active = false;
      this.setData({ couponExpanded: false });
      this._readVersion = (this._readVersion || 0) + 1;
    },
    onUnload() {
      this.onHide();
    },
    assertOwner() {
      assertBinding(resolveApp(), this._binding);
    },
    scrubChangedOwner() {
      try {
        this.assertOwner();
        return false;
      } catch (_) {
        this._draft = null;
        this.setData({
          draft: null,
          quote: null,
          coupons: [],
          couponExpanded: false,
          selectedCouponId: "",
          invalidMessage: "登录状态已变化，请返回活动详情重新进入",
        });
        return true;
      }
    },
    coverFailed() {
      if (this.data.draft) this.setData({ draft: { ...this.data.draft, coverImageUrl: "" } });
    },
    avatarFailed() {
      if (this.data.draft) this.setData({ draft: { ...this.data.draft, avatarUrl: "" } });
    },
    showDraft() {
      const p = this._draft.presentation || {};
      const activityNotice = p.activityNotice || activityNoticeForDetail(null);
      const previous = this.data.draft;
      const changed =
        previous &&
        (previous.activityNotice !== activityNotice ||
          (previous.activityNoticeVersion || 0) !== (p.activityNoticeVersion || 0) ||
          (previous.cancellationPolicyVersion || "") !== (p.cancellationPolicyVersion || "") ||
          (previous.cancellationPolicyContent || "") !== (p.cancellationPolicyContent || ""));
      this.setData({
        draft: {
          ...p,
          activityNotice,
          scheduleText: formatSessionRange(p.startAt, p.endAt),
          startAt: formatDateTime(p.startAt),
          endAt: formatDateTime(p.endAt),
        },
        ...(changed ? { noticeAcknowledged: false, noticeExpanded: true } : {}),
      });
    },
    async refreshPreparation() {
      const version = (this._readVersion = (this._readVersion || 0) + 1);
      this.setData({ loading: true, quoteError: "" });
      try {
        this.assertOwner();
        // An uncertain registration must replay its frozen body and operation.
        if (this._draft.submissionStarted) {
          const q = this._draft.confirmedQuote;
          this.showDraft();
          this.setData({
            writeUnknown: true,
            quote: q
              ? {
                  ...q,
                  priceText: formatCurrency(q.original_price_cents),
                  discountText: formatCurrency(q.discount_cents),
                  payableText: formatCurrency(q.payable_cents),
                }
              : null,
            submitMessage: "提交结果尚未确认，请使用原操作查询并重试",
          });
          return;
        }
        const app = resolveApp();
        const currentDraft = app.getRegistrationDraft();
        if (!currentDraft || currentDraft.sessionId !== this._sessionId)
          throw new Error("报名草稿已失效，请返回活动详情重新进入");
        const preparation = await loadPreparation(api, app, this._sessionId);
        this.assertOwner();
        if (!this._active || version !== this._readVersion) return;
        if (hasPendingQuestionnaire(app, this._sessionId, preparation.binding)) {
          this._draft = currentDraft;
          this.showDraft();
          this.factsChanged("上次问卷提交还未确认，请返回核对后继续。");
          return;
        }
        const expected = currentDraft.payload;
        if (
          preparation.detail.publication_version !== expected.instance_publication_version ||
          preparation.detail.price_cents !== expected.price_cents ||
          ((preparation.questionnaire && preparation.questionnaire.questionnaire_version_id) ||
            null) !== expected.questionnaire_version_id ||
          !preparation.contactComplete ||
          !preparation.answered
        ) {
          this._draft = currentDraft;
          this.showDraft();
          this.factsChanged();
          return;
        }
        const built = buildPreparedDraft(preparation, api, {
          idempotencyKey: currentDraft.idempotencyKey,
        });
        if (!built.ok) throw new Error("报名资料已变化，请返回刷新");
        if (expected.coupon_id) built.value.payload.coupon_id = expected.coupon_id;
        if (JSON.stringify(expected) !== JSON.stringify(built.value.payload))
          built.value.idempotencyKey = api.newIdempotencyKey();
        built.value.presentation.coverImageUrl = preparation.view.coverImageUrl;
        built.value.presentation.activityType = preparation.view.activityType;
        const profile = app.getXiangwanProfile && app.getXiangwanProfile();
        built.value.presentation.avatarUrl = (profile && profile.avatarUrl) || "";
        this._draft = built.value;
        app.setRegistrationDraft(this._draft);
        this.showDraft();
        this.setData({
          selectedCouponId: expected.coupon_id || "",
          conflicted: false,
          conflictAction: "",
          submitMessage: "",
        });
        await this.loadQuote();
        if (this._active && version === this._readVersion) await this.loadCoupons();
      } catch (error) {
        if (this._active && version === this._readVersion) {
          try {
            this.assertOwner();
          } catch (_) {
            this._draft = null;
            this.setData({ draft: null, invalidMessage: "登录状态已变化，请返回活动详情重新进入" });
            return;
          }
          this.setData({ quoteError: getUserMessage(error, "报名费用暂无法确认，请重试") });
          if (!this.data.draft && this._draft) this.showDraft();
        }
      } finally {
        if (this._active && version === this._readVersion) this.setData({ loading: false });
      }
    },
    async requestQuote(draft) {
      try {
        return { quote: await api.previewRegistration(draft.sessionId, draft.payload) };
      } catch (error) {
        if (
          registrationConflictReason(error) !== "registration_coupon_unavailable" ||
          !draft.payload.coupon_id
        )
          throw error;
        this.assertOwner();
        if (!this._active || this._draft !== draft) throw error;
        return this.quoteWithoutCoupon(draft);
      }
    },
    async quoteWithoutCoupon(draft) {
      const { coupon_id: unavailableCoupon, ...payload } = draft.payload;
      const quote = await api.previewRegistration(draft.sessionId, payload);
      return { quote, payload, unavailableCoupon };
    },
    applyQuote(draft, { quote, payload, unavailableCoupon }) {
      if (unavailableCoupon) {
        draft.payload = payload;
        draft.idempotencyKey = api.newIdempotencyKey();
        this._couponReadVersion = (this._couponReadVersion || 0) + 1;
        this.setData({
          selectedCouponId: "",
          couponLoading: false,
          coupons: this.data.coupons.filter((coupon) => coupon.couponId !== unavailableCoupon),
          couponNotice: "所选优惠券已不可用，请核对原价或重新选券。",
        });
      }
      draft.confirmedQuote = quote;
      resolveApp().setRegistrationDraft(draft);
      this.setData({
        quote: {
          ...quote,
          priceText: formatCurrency(quote.original_price_cents),
          discountText: formatCurrency(quote.discount_cents),
          payableText: formatCurrency(quote.payable_cents),
        },
      });
    },
    async loadQuote(withoutCoupon = false) {
      if (!this._draft || this._draft.submissionStarted) return;
      const version = (this._quoteVersion = (this._quoteVersion || 0) + 1);
      const draft = this._draft;
      this.setData({ quoteLoading: true, quoteError: "", quote: null });
      try {
        this.assertOwner();
        const result = withoutCoupon
          ? await this.quoteWithoutCoupon(draft)
          : await this.requestQuote(draft);
        this.assertOwner();
        if (!this._active || version !== this._quoteVersion || this._draft !== draft) return;
        this.applyQuote(draft, result);
        return result.quote;
      } catch (error) {
        if (this._active && version === this._quoteVersion) {
          if (this.scrubChangedOwner()) return;
          this.setData({ quoteError: getUserMessage(error, "费用确认失败，请重新读取") });
          if (Number(error.statusCode) === 409) this.factsChanged();
        }
      } finally {
        if (this._active && version === this._quoteVersion) this.setData({ quoteLoading: false });
      }
    },
    async loadCoupons() {
      if (typeof api.getMyCoupons !== "function") return;
      const version = (this._couponReadVersion = (this._couponReadVersion || 0) + 1);
      const draft = this._draft;
      this.setData({ couponLoading: true, couponMessage: "" });
      try {
        const coupons = new Map();
        const visitedCursors = new Set();
        let cursor = "";
        do {
          this.assertOwner();
          const page = projectCouponsPage(
            await api.getMyCoupons({ state: "available", limit: 100, cursor }),
          );
          this.assertOwner();
          if (!this._active || this._draft !== draft || version !== this._couponReadVersion) return;
          for (const coupon of page.items) {
            if (couponAppliesToDraft(coupon, draft.presentation))
              coupons.set(coupon.couponId, coupon);
          }
          cursor = page.nextCursor;
          if (cursor && visitedCursors.has(cursor)) throw new Error("优惠券分页读取未完成");
          if (cursor) visitedCursors.add(cursor);
        } while (cursor);
        this.setData({
          coupons: [...coupons.values()].sort((a, b) => b.faceValueCents - a.faceValueCents),
        });
      } catch (error) {
        if (
          this._active &&
          this._draft === draft &&
          version === this._couponReadVersion &&
          !this.scrubChangedOwner()
        )
          this.setData({ couponMessage: getUserMessage(error, "优惠券暂无法读取") });
      } finally {
        if (this._active && version === this._couponReadVersion)
          this.setData({ couponLoading: false });
      }
    },
    toggleCoupons() {
      if (
        !this._active ||
        this.data.submitting ||
        this.data.writeUnknown ||
        this.data.conflicted ||
        this.data.loading ||
        this.data.couponLoading ||
        this.data.quoteLoading ||
        !this.data.coupons.length
      )
        return;
      this.setData({ couponExpanded: !this.data.couponExpanded });
    },
    closeCoupons() {
      this.setData({ couponExpanded: false });
    },
    couponVisibilityChanged(event) {
      if (!event.detail.visible) this.closeCoupons();
    },
    retryCoupons() {
      if (
        !this._active ||
        !this._draft ||
        this.data.submitting ||
        this.data.writeUnknown ||
        this.data.conflicted ||
        this.data.loading
      )
        return;
      if (!this.scrubChangedOwner()) void this.loadCoupons();
    },
    selectCoupon(event) {
      if (
        !this._draft ||
        this.data.submitting ||
        this.data.writeUnknown ||
        this.data.conflicted ||
        this.data.quoteLoading
      )
        return;
      const id = String(
        event.detail && event.detail.value !== undefined
          ? event.detail.value
          : event.currentTarget.dataset.couponId || "",
      ).toLowerCase();
      if (id && !this.data.coupons.some((c) => c.couponId === id)) return;
      if (id === (this._draft.payload.coupon_id || "")) {
        this.closeCoupons();
        return;
      }
      const payload = { ...this._draft.payload };
      if (id) payload.coupon_id = id;
      else delete payload.coupon_id;
      this._draft = { ...this._draft, payload, idempotencyKey: api.newIdempotencyKey() };
      resolveApp().setRegistrationDraft(this._draft);
      this.setData({
        selectedCouponId: id,
        couponExpanded: false,
        couponNotice: "",
        submitMessage: "",
      });
      void this.loadQuote();
    },
    updateNotice(event) {
      if (!this.data.submitting && !this.data.writeUnknown)
        this.setData({
          noticeAcknowledged: (event.detail.value || []).includes("notice"),
          submitMessage: "",
        });
    },
    toggleNotice() {
      this.setData({ noticeExpanded: !this.data.noticeExpanded });
    },
    openPoliciesPage() {
      if (typeof wx !== "undefined" && typeof wx.navigateTo === "function") {
        wx.navigateTo({ url: "/pages/policies/index?section=cancellation" });
      }
    },
    editContact() {
      this.openEditor("edit_contact=1");
    },
    editQuestionnaire() {
      this.openEditor("edit_questionnaire=1");
    },
    openEditor(mode) {
      if (!this._draft || this.data.submitting || this.data.writeUnknown || this.data.conflicted)
        return;
      if (typeof wx !== "undefined")
        wx.navigateTo({
          url: `/pages/registration/index?session_id=${this._sessionId}&${mode}&return_confirmation=1`,
        });
    },
    factsChanged(message = "活动、优惠或报名资料已变化，请刷新资料后重新核对") {
      const app = resolveApp();
      if (app && app.markRegistrationConflict) app.markRegistrationConflict(this._sessionId);
      this.setData({
        conflicted: true,
        conflictAction: "refresh_form",
        quote: null,
        submitMessage: message,
      });
    },
    submitRegistration() {
      if (this._submitPromise) return this._submitPromise;
      if (
        !this._draft ||
        this.data.submitted ||
        this.data.conflicted ||
        this.data.loading ||
        this.data.quoteLoading
      )
        return;
      if (!this.data.noticeAcknowledged && !this._draft.submissionStarted) {
        this.setData({ submitMessage: "请先阅读并同意《活动须知》" });
        return;
      }
      if (!this._draft.submissionStarted && (!this.data.quote || this.data.quoteError)) return;
      this.setData({ submitting: true, submitMessage: "" });
      this._submitPromise = this.performSubmission().finally(() => {
        this._submitPromise = null;
        if (this._active) this.setData({ submitting: false });
      });
      return this._submitPromise;
    },
    async performSubmission() {
      const draft = this._draft;
      let sent = false;
      try {
        this.assertOwner();
        if (!draft.submissionStarted) {
          if (hasPendingQuestionnaire(resolveApp(), draft.sessionId, this._binding)) {
            this.factsChanged("上次问卷提交还未确认，请返回核对后继续。");
            return;
          }
          // Recheck the published notice before the first effect. An unknown
          // request still replays its frozen original payload without new reads.
          const detail = await api.getSessionDetail(draft.sessionId);
          this.assertOwner();
          if (!this._active) return;
          if (optionalSessionId(detail.session_id) !== draft.sessionId)
            throw new Error("活动信息已变化，请返回刷新");
          const activityNotice = activityNoticeForDetail(detail);
          const activityNoticeVersion = activityNoticeVersionForDetail(detail);
          if (
            activityNotice !==
              (draft.presentation.activityNotice || activityNoticeForDetail(null)) ||
            activityNoticeVersion !== (draft.presentation.activityNoticeVersion || 0)
          ) {
            draft.presentation.activityNotice = activityNotice;
            draft.presentation.activityNoticeVersion = activityNoticeVersion;
            resolveApp().setRegistrationDraft(draft);
            this.showDraft();
            this.setData({
              noticeAcknowledged: false,
              noticeExpanded: true,
              submitMessage: "活动须知已更新，请重新阅读并同意后提交",
            });
            return;
          }
          const confirmed = draft.confirmedQuote;
          const result = await this.requestQuote(draft);
          this.assertOwner();
          if (!this._active || this._draft !== draft) return;
          if (
            result.unavailableCoupon ||
            !confirmed ||
            financialFacts(result.quote) !== financialFacts(confirmed)
          ) {
            this.applyQuote(draft, result);
            this.setData({ submitMessage: "费用已变化，请重新核对后提交" });
            return;
          }
          if (activityNoticeVersion)
            draft.payload.notice_consent = { version: activityNoticeVersion, agreed: true };
          draft.submissionStarted = true;
          resolveApp().setRegistrationDraft(draft);
        }
        sent = true;
        const receipt = await api.createRegistration(
          draft.sessionId,
          draft.payload,
          draft.idempotencyKey,
        );
        this.assertOwner();
        const app = resolveApp();
        if (app.setRegistrationReceipt) app.setRegistrationReceipt(receipt);
        app.clearRegistrationDraft();
        this._completed = receipt;
        this._draft = null;
        if (this._active) {
          this.setData({ draft: null, submitted: true });
          this.openResult(receipt);
        }
        return receipt;
      } catch (error) {
        try {
          this.assertOwner();
        } catch (_) {
          if (this._active)
            this.setData({ draft: null, invalidMessage: "登录状态已变化，请重新进入报名" });
          this._draft = null;
          return null;
        }
        const unknown = draft.submissionStarted && isUnknownWriteResult(error);
        if (unknown) {
          if (this._active)
            this.setData({
              writeUnknown: true,
              submitMessage: "提交结果尚未确认，请保留本页，使用原操作安全重试",
            });
        } else {
          draft.submissionStarted = false;
          if (this._active) this.setData({ writeUnknown: false });
          resolveApp().setRegistrationDraft(draft);
          if (this._active) {
            const reason = registrationConflictReason(error);
            if (reason === "registration_coupon_unavailable" && draft.payload.coupon_id) {
              await this.loadQuote(true);
            } else if (
              reason === "registration_facts_changed" ||
              (Number(error.statusCode) === 409 && !sent)
            )
              this.factsChanged();
            else if (reason)
              this.setData({
                conflicted: true,
                conflictAction: "open_registrations",
                submitMessage: "报名状态已变化，请到“我的报名”核对已有记录",
              });
            else this.setData({ submitMessage: getUserMessage(error, "报名提交失败，请稍后重试") });
          }
        }
        return null;
      }
    },
    openResult(receipt) {
      if (typeof wx === "undefined") return;
      const order = receipt.order && receipt.order.order_id;
      const query = order
        ? `order_id=${encodeURIComponent(order)}`
        : `registration_id=${encodeURIComponent(receipt.registration_id)}`;
      wx.reLaunch({
        url: `/pages/order-detail/index?${query}&registration_flow=1`,
        fail: () => this.openMyRegistrations(),
      });
    },
    backToDetail() {
      this.returnTo("session-detail");
    },
    backToForm() {
      if (!this.data.writeUnknown) this.returnTo("registration");
    },
    returnTo(route) {
      if (this.data.submitting || this.data.writeUnknown || typeof wx === "undefined") return;
      if (!this._sessionId) {
        wx.reLaunch({ url: "/pages/index/index" });
        return;
      }
      const url = `/pages/${route}/index?session_id=${this._sessionId}`;
      const pages = typeof getCurrentPages === "function" ? getCurrentPages() : [];
      const index = pages.findIndex(
        (p) => p.route === `pages/${route}/index` && p._sessionId === this._sessionId,
      );
      if (index >= 0 && index < pages.length - 1)
        wx.navigateBack({ delta: pages.length - 1 - index, fail: () => wx.redirectTo({ url }) });
      else wx.redirectTo({ url });
    },
    retry() {
      if (!this.data.submitting) void this.refreshPreparation();
    },
    openMyRegistrations() {
      if (typeof wx !== "undefined") wx.reLaunch({ url: "/pages/my-registrations/index" });
    },
  };
}
if (typeof Page === "function") Page(createRegistrationConfirmPageDefinition());
module.exports = {
  createRegistrationConfirmPageDefinition,
  optionalSessionId,
  registrationConflictReason,
};
