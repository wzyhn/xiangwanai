"use strict";
const {
  showPageDialog,
  resolvePageDialog,
  dialogPageMethods,
} = require("../../utils/tdesign-feedback");

const { projectOrderDetail } = require("../../features/orders/model");
const {
  successfulOrder,
  successfulRegistration,
  registrationSuccessURL,
} = require("../../features/orders/result");
const {
  readPaymentOperation,
  savePaymentOperation,
  markPaymentCashierInvocation,
  clearPaymentOperation,
} = require("../../features/orders/payment-operation");
const { canonicalUUID, xiangwanApi } = require("../../services/xiangwan-api");
const { getUserMessage, isUnknownWriteResult } = require("../../utils/errors");
const activeCashiers = new Set();

function resolveApp() {
  if (typeof getApp !== "function") return null;
  try {
    return getApp();
  } catch (_error) {
    return null;
  }
}

function sameAuthBinding(app, binding) {
  if (!app || typeof app.getXiangwanAuthBinding !== "function") return false;
  const current = app.getXiangwanAuthBinding();
  return Boolean(
    current &&
      current.principalId === binding.principalId &&
      current.generation === binding.generation,
  );
}

function invokeWeChatPayment(parameters, holdExpiresAt) {
  if (typeof wx === "undefined" || typeof wx.requestPayment !== "function") {
    return Promise.resolve({ failureReason: "unavailable" });
  }
  return new Promise((resolve) => {
    const holdRemaining = Date.parse(holdExpiresAt) - Date.now();
    const timeoutMs = Number.isFinite(holdRemaining)
      ? Math.min(600000, Math.max(30000, holdRemaining + 5000))
      : 600000;
    const timeout = setTimeout(() => settle({ failureReason: "callback_timeout" }), timeoutMs);
    function settle(result) {
      clearTimeout(timeout);
      resolve(result);
    }
    try {
      wx.requestPayment({
        timeStamp: parameters.timeStamp,
        nonceStr: parameters.nonceStr,
        package: parameters.package,
        signType: parameters.signType,
        paySign: parameters.paySign,
        success: () => settle({ returnedSuccess: true }),
        fail: (failure) => {
          const errMsg = String(failure?.errMsg || failure?.message || "");
          if (/cancel/i.test(errMsg)) {
            // A cancellation is not a payment fact. Keep the server query so a
            // payment that reached WeChat just before the callback can settle.
            settle({ cancelled: true });
            return;
          }
          const errno = failure?.errno;
          const errCode = failure?.errCode;
          let failureReason = "sdk_failure";
          if (String(errno) === "102" || /no permission|access denied|\bbanned\b/i.test(errMsg)) {
            failureReason = "permission";
          } else if (/parameter|signature|sign[ _-]?error/i.test(errMsg)) {
            failureReason = "parameters";
          }
          settle({ failureReason, errno, errCode });
        },
        complete: () => settle({ failureReason: "callback_missing" }),
      });
    } catch (_error) {
      settle({ failureReason: "sdk_exception" });
    }
  });
}

const PAYMENT_FAILURE_MESSAGES = {
  permission: "微信限制了当前小程序使用支付。请联系活动方核对支付权限。",
  parameters: "微信未接受本次支付参数。请联系活动方核对这笔订单。",
  unavailable: "当前环境无法打开微信收银台，请在手机微信中查看这笔订单。",
  callback_timeout: "等待微信返回已超时，可继续查询这笔订单。",
  callback_missing: "微信收银台已关闭，可继续查询这笔订单。",
};

function recordPaymentInvocationFailure(orderId, { failureReason, errno, errCode }) {
  if (typeof wx === "undefined") return;
  try {
    const numericCode = (value) => (/^-?\d{1,7}$/.test(String(value)) ? Number(value) : null);
    wx.getRealtimeLogManager?.()?.warn?.("xiangwan.payment.invocation_failed", {
      orderSuffix: orderId.slice(-8),
      reason: failureReason,
      errno: numericCode(errno),
      errCode: numericCode(errCode),
    });
  } catch (_error) {
    // Optional diagnostics must never interrupt authoritative payment queries.
  }
}

function queryMessage(result) {
  if (result.next_action === "payment_confirmed") return "支付已由服务端确认，请查看报名状态。";
  if (result.next_action === "payment_closed") return "订单已关闭，请查看最新订单状态。";
  if (result.next_action === "refund_processing")
    return "支付已核实，报名资格未保留，退款正在处理。";
  if (result.retry_payment_allowed === true) {
    return "微信确认当前未付款；请先核对扣款记录，再决定是否继续支付。";
  }
  return "支付结果仍在确认中，请勿重复付款，稍后可再次查询。";
}

function isTerminalPaymentStatus(status) {
  return ["paid_confirmed", "settled_zero", "closed_unpaid"].includes(status);
}

function createOrderDetailPageDefinition(api = xiangwanApi) {
  return {
    ...dialogPageMethods,
    data: {
      uiDialog: null,
      freeRegistration: null,
      loading: true,
      showMore: false,
      errorMessage: "",
      resultNavigationMessage: "",
      detail: null,
      paymentBusy: false,
      paymentMessage: "",
      paymentNeedsQuery: false,
      prepayRetryAvailable: false,
    },

    onLoad(options = {}) {
      this._active = true;
      this._registrationFlow = options.registration_flow === "1";
      try {
        if (!options.order_id && options.registration_id)
          this._freeRegistrationId = canonicalUUID(options.registration_id, "报名记录");
        else this._orderId = canonicalUUID(options.order_id, "订单");
      } catch (error) {
        this.setData({ loading: false, errorMessage: getUserMessage(error, "订单链接无效") });
        return;
      }
      this._skipNextShowRefresh = true;
      void this.loadDetail();
    },

    onShow() {
      this._active = true;
      // A payment/query can finish while another page is visible. Its finally
      // must not update that hidden page; derive the busy state on return.
      this.setData({ paymentBusy: Boolean(this._paymentPromise) });
      if (this._detailBinding && !sameAuthBinding(resolveApp(), this._detailBinding)) {
        this._detailBinding = null;
        this._freshRetryPermit = null;
        this._paymentAvailable = false;
        this._resultNavigation = null;
        this._resultNavigated = false;
        this.setData({
          detail: null,
          freeRegistration: null,
          paymentMessage: "",
          resultNavigationMessage: "",
          paymentNeedsQuery: false,
          prepayRetryAvailable: false,
        });
      }
      if (this._skipNextShowRefresh) {
        this._skipNextShowRefresh = false;
        return;
      }
      if (this._orderId || this._freeRegistrationId) void this.loadDetail();
    },

    onHide() {
      this._active = false;
      resolvePageDialog(this, false);
      this._freshRetryPermit = null;
      this._requestVersion = Number(this._requestVersion || 0) + 1;
    },

    onUnload() {
      this._active = false;
      this._resultNavigation = null;
      resolvePageDialog(this, false);
      this._freshRetryPermit = null;
      this._requestVersion = Number(this._requestVersion || 0) + 1;
    },

    onPullDownRefresh() {
      return this.loadDetail();
    },

    async loadDetail() {
      if (this._freeRegistrationId) return this.loadFreeResult();
      if (!this._orderId) return;
      const version = Number(this._requestVersion || 0) + 1;
      this._requestVersion = version;
      this.setData({ loading: true, errorMessage: "", resultNavigationMessage: "" });
      try {
        const app = resolveApp();
        if (!app || typeof app.ensureAuthenticated !== "function") {
          throw new Error("runtime unavailable");
        }
        await app.ensureAuthenticated();
        const binding =
          typeof app.getXiangwanAuthBinding === "function" ? app.getXiangwanAuthBinding() : null;
        if (typeof app.getXiangwanAuthBinding === "function" && (!binding || !binding.principalId))
          throw new Error("auth unavailable");
        if (this._detailBinding && !sameAuthBinding(app, this._detailBinding)) {
          this._detailBinding = null;
          this._freshRetryPermit = null;
          this._paymentAvailable = false;
          this._resultNavigation = null;
          this._resultNavigated = false;
          this.setData({
            detail: null,
            paymentMessage: "",
            paymentNeedsQuery: false,
            prepayRetryAvailable: false,
          });
        }
        const [raw, policies] = await Promise.all([
          api.getMyOrderDetail(this._orderId),
          typeof api.getPublicPolicies === "function"
            ? api.getPublicPolicies().catch(() => null)
            : Promise.resolve(null),
        ]);
        const paymentAvailable = Boolean(
          policies &&
            policies.capabilities &&
            policies.capabilities.wechat_payment_available === true,
        );
        const detail = projectOrderDetail(raw, { wechatPaymentAvailable: paymentAvailable });
        if (!this._active || version !== this._requestVersion) return;
        if (binding && !sameAuthBinding(app, binding)) {
          this._detailBinding = null;
          this._freshRetryPermit = null;
          this._paymentAvailable = false;
          this.setData({
            detail: null,
            paymentMessage: "",
            paymentNeedsQuery: false,
            prepayRetryAvailable: false,
            errorMessage: "登录状态已变化，请重新加载订单。",
          });
          return;
        }
        this._detailBinding = binding;
        this._paymentAvailable = paymentAvailable;
        const terminal = isTerminalPaymentStatus(detail.order.paymentStatus);
        let savedOperation;
        if (terminal) {
          this._freshRetryPermit = null;
          try {
            clearPaymentOperation(wx, this._orderId);
          } catch (_error) {
            /* read remains usable */
          }
        } else if (detail.order.canPay && binding) {
          try {
            savedOperation = readPaymentOperation(
              typeof wx === "undefined" ? null : wx,
              binding.principalId,
              this._orderId,
            );
          } catch (_error) {
            // Reading an order remains available when recovery storage is unavailable.
          }
        }
        const prepayRetryAvailable =
          savedOperation?.may_have_opened_cashier === false &&
          savedOperation.order_version === detail.order.orderVersion &&
          savedOperation.payable_cents === detail.order.payableCents;
        this.setData({
          detail,
          prepayRetryAvailable,
          paymentNeedsQuery: terminal
            ? false
            : detail.order.paymentConfirmationPending ||
              Boolean(savedOperation && !this._freshRetryPermit) ||
              this.data.paymentNeedsQuery,
          paymentMessage: terminal ? "" : this.data.paymentMessage,
        });
        this.advanceRegistrationFlow(detail);
        return detail;
      } catch (error) {
        if (this._active && version === this._requestVersion) {
          this.setData({ errorMessage: getUserMessage(error, "订单详情加载失败") });
        }
      } finally {
        if (this._active && version === this._requestVersion) {
          this.setData({ loading: false });
        }
        if (typeof wx !== "undefined" && wx.stopPullDownRefresh) wx.stopPullDownRefresh();
      }
    },

    async loadFreeResult() {
      const version = (this._requestVersion = Number(this._requestVersion || 0) + 1);
      this.setData({ loading: true, errorMessage: "", resultNavigationMessage: "" });
      try {
        const app = resolveApp();
        await app.ensureAuthenticated({ collectContact: false });
        const binding = app.getXiangwanAuthBinding();
        if (!binding || !binding.principalId) throw new Error("登录状态已变化，请重新读取");
        const raw = await api.getMyRegistrationDetail(this._freeRegistrationId);
        if (!sameAuthBinding(app, binding)) throw new Error("登录状态已变化，请重新读取");
        if (!this._active || version !== this._requestVersion) return;
        this._detailBinding = binding;
        if (raw.registration.order && raw.registration.order.order_id) {
          this.openResult(
            `/pages/order-detail/index?order_id=${encodeURIComponent(raw.registration.order.order_id)}&registration_flow=${this._registrationFlow ? "1" : "0"}`,
            "暂时无法打开关联订单，可重新打开。",
          );
          return;
        }
        this.setData({ freeRegistration: raw.registration });
        if (this._registrationFlow && successfulRegistration(raw))
          this.openResult(registrationSuccessURL(this._freeRegistrationId));
      } catch (error) {
        if (this._active && version === this._requestVersion)
          this.setData({
            freeRegistration: null,
            errorMessage: getUserMessage(error, "报名结果暂无法确认，请重试"),
          });
      } finally {
        if (this._active && version === this._requestVersion) this.setData({ loading: false });
      }
    },

    advanceRegistrationFlow(detail) {
      if (!this._registrationFlow || !this._active || this._resultNavigated) return;
      if (successfulOrder(detail.order)) {
        this.openResult(registrationSuccessURL(detail.order.registrationId));
      } else if (
        detail.order.canPay &&
        !this.data.paymentNeedsQuery &&
        !this._autoPayStarted &&
        !this._paymentPromise
      ) {
        this._autoPayStarted = true;
        void this.startPayment();
      }
    },

    openResult(url, failureMessage = "报名已确认，暂时无法打开结果页，可重新打开。") {
      if (!this._active || this._resultNavigation || this._resultNavigated) return;
      const navigation = {};
      const binding = this._detailBinding;
      this._resultNavigation = navigation;
      const settle = (success) => {
        if (this._resultNavigation !== navigation) return;
        this._resultNavigation = null;
        if (binding && !sameAuthBinding(resolveApp(), binding)) return;
        if (success) this._resultNavigated = true;
        else if (this._active) this.setData({ resultNavigationMessage: failureMessage });
      };
      try {
        if (typeof wx === "undefined" || typeof wx.redirectTo !== "function") {
          settle(false);
          return;
        }
        wx.redirectTo({ url, success: () => settle(true), fail: () => settle(false) });
      } catch (_error) {
        settle(false);
      }
    },

    toggleMore() {
      this.setData({ showMore: !this.data.showMore });
    },

    retry() {
      void this.loadDetail();
    },

    startPayment() {
      if (this._paymentPromise || !this._orderId || !this._active) return this._paymentPromise;
      this.setData({ paymentBusy: true, paymentMessage: "", errorMessage: "" });
      this._paymentPromise = this.beginPayment()
        .catch((error) => {
          if (!this._active || isTerminalPaymentStatus(this.data.detail?.order.paymentStatus))
            return;
          this.setData({
            paymentNeedsQuery:
              error.paymentWriteUnknown === true ? true : this.data.paymentNeedsQuery,
            paymentMessage:
              error.paymentWriteUnknown === true
                ? "支付请求结果尚未确认，请先查询订单，勿重新生成支付操作。"
                : getUserMessage(error, "支付暂不可用，请刷新订单后重试"),
          });
        })
        .finally(() => {
          this._paymentPromise = null;
          if (this._active) this.setData({ paymentBusy: false });
        });
      return this._paymentPromise;
    },

    async beginPayment() {
      const app = resolveApp();
      if (
        !app ||
        typeof app.ensureAuthenticated !== "function" ||
        typeof app.getXiangwanAuthBinding !== "function"
      )
        throw new Error("runtime unavailable");
      await app.ensureAuthenticated();
      const binding = app.getXiangwanAuthBinding();
      if (!binding || !binding.principalId) throw new Error("auth unavailable");
      const [raw, policies] = await Promise.all([
        api.getMyOrderDetail(this._orderId),
        api.getPublicPolicies(),
      ]);
      if (!sameAuthBinding(app, binding)) throw new Error("auth changed");
      if (!this._active || isTerminalPaymentStatus(this.data.detail?.order.paymentStatus)) return;
      const available =
        policies.capabilities && policies.capabilities.wechat_payment_available === true;
      const order = projectOrderDetail(raw, { wechatPaymentAvailable: available }).order;
      if (
        !order.canPay ||
        order.paymentStatus !== "pending" ||
        order.payableCents < 1 ||
        !Number.isSafeInteger(order.orderVersion) ||
        order.orderVersion < 1
      ) {
        await this.loadDetail();
        if (this._active) this.setData({ paymentMessage: "订单目前不可支付，请以最新状态为准。" });
        return;
      }
      const storage = typeof wx === "undefined" ? null : wx;
      let operation = readPaymentOperation(storage, binding.principalId, this._orderId);
      if (
        operation &&
        (operation.order_version !== order.orderVersion ||
          operation.payable_cents !== order.payableCents)
      ) {
        if (this._active)
          this.setData({
            paymentNeedsQuery: true,
            paymentMessage: "订单金额或版本已变化，请先查询支付结果并联系活动方处理。",
          });
        return;
      }
      if (operation && operation.may_have_opened_cashier !== false) {
        const permit = this._freshRetryPermit;
        this._freshRetryPermit = null;
        if (
          !permit ||
          permit.principalId !== binding.principalId ||
          permit.orderVersion !== order.orderVersion ||
          permit.payableCents !== order.payableCents ||
          permit.expiresAt <= Date.now()
        ) {
          const query = await api.queryWeChatPayment(this._orderId);
          if (query.retry_payment_allowed !== true) {
            await this.applyPaymentQueryResult(query, binding);
            return;
          }
        }
      } else if (!operation) {
        operation = savePaymentOperation(
          storage,
          binding.principalId,
          this._orderId,
          order.orderVersion,
          order.payableCents,
          api.newIdempotencyKey(),
        );
      }
      if (!sameAuthBinding(app, binding)) throw new Error("auth changed");
      if (!this._active || isTerminalPaymentStatus(this.data.detail?.order.paymentStatus)) return;
      this.setData({ prepayRetryAvailable: operation.may_have_opened_cashier === false });
      let prepay;
      try {
        prepay = await api.createWeChatPrepayAttempt(
          this._orderId,
          operation.order_version,
          operation.payable_cents,
          operation.operation_key,
        );
      } catch (error) {
        if (isUnknownWriteResult(error)) error.paymentWriteUnknown = true;
        else if (Number(error.statusCode) === 409) {
          const current = await this.loadDetail();
          if (
            this._active &&
            sameAuthBinding(app, binding) &&
            current?.order.paymentStatus === "closed_unpaid"
          ) {
            this.setData({ paymentMessage: getUserMessage(error, "订单已关闭") });
            return;
          }
        }
        throw error;
      }
      if (!sameAuthBinding(app, binding)) throw new Error("auth changed");
      if (!this._active || isTerminalPaymentStatus(this.data.detail?.order.paymentStatus)) return;
      if (prepay.next_action !== "invoke_wechat_payment") {
        if (this._active)
          this.setData({
            paymentNeedsQuery: true,
            paymentMessage: "支付请求仍在确认中，请稍后查询订单，勿重复付款。",
          });
        if (prepay.attempt_status === "unknown") await this.verifyPaymentResult();
        return;
      }
      const orderId = this._orderId;
      if (activeCashiers.has(orderId)) return;
      let paymentInvocation;
      activeCashiers.add(orderId);
      try {
        markPaymentCashierInvocation(storage, operation);
        this.setData({ prepayRetryAvailable: false });
        paymentInvocation = await invokeWeChatPayment(
          prepay.payment_parameters,
          prepay.hold_expires_at,
        );
      } finally {
        activeCashiers.delete(orderId);
      }
      if (!sameAuthBinding(app, binding)) throw new Error("auth changed");
      if (paymentInvocation.failureReason) {
        recordPaymentInvocationFailure(this._orderId, paymentInvocation);
      }
      if (this._active && !isTerminalPaymentStatus(this.data.detail?.order.paymentStatus))
        this.setData({
          paymentNeedsQuery: true,
          paymentMessage: paymentInvocation.failureReason
            ? "支付未完成，正在核对订单状态…"
            : paymentInvocation.cancelled
              ? "已取消支付，正在向服务端核对订单状态…"
              : "正在向服务端核对微信支付结果…",
        });
      let queriedResult;
      try {
        queriedResult = await this.verifyPaymentResult(paymentInvocation);
      } finally {
        const querySettled =
          queriedResult &&
          ["payment_confirmed", "payment_closed", "refund_processing"].includes(
            queriedResult.next_action,
          );
        if (
          this._active &&
          !this._resultNavigated &&
          !querySettled &&
          !isTerminalPaymentStatus(this.data.detail && this.data.detail.order.paymentStatus) &&
          (paymentInvocation.failureReason || paymentInvocation.cancelled)
        ) {
          const message = PAYMENT_FAILURE_MESSAGES[paymentInvocation.failureReason];
          showPageDialog(this, {
            title: paymentInvocation.cancelled
              ? "已取消支付"
              : paymentInvocation.failureReason?.startsWith("callback_")
                ? "支付结果待确认"
                : "支付失败",
            content:
              (message || "已返回当前订单，请先查询支付结果。") +
              (paymentInvocation.cancelled
                ? ""
                : " 如需联系活动方，请提供订单尾号 " + orderId.slice(-8) + "。"),
            showCancel: false,
          });
        }
      }
    },

    verifyPayment() {
      if (this._paymentPromise || !this._orderId || !this._active) return this._paymentPromise;
      this.setData({ paymentBusy: true, paymentMessage: "" });
      this._paymentPromise = this.verifyPaymentResult()
        .catch((error) => {
          if (this._active && !isTerminalPaymentStatus(this.data.detail?.order.paymentStatus))
            this.setData({
              paymentNeedsQuery: true,
              paymentMessage: getUserMessage(error, "支付结果暂无法确认，请稍后再次查询"),
            });
        })
        .finally(() => {
          this._paymentPromise = null;
          if (this._active) this.setData({ paymentBusy: false });
        });
      return this._paymentPromise;
    },

    async verifyPaymentResult(cashier) {
      const app = resolveApp();
      if (!app || typeof app.ensureAuthenticated !== "function")
        throw new Error("runtime unavailable");
      await app.ensureAuthenticated();
      const binding =
        typeof app.getXiangwanAuthBinding === "function" ? app.getXiangwanAuthBinding() : null;
      if (binding && !sameAuthBinding(app, binding)) throw new Error("auth changed");
      const result = await api.queryWeChatPayment(this._orderId, cashier);
      return this.applyPaymentQueryResult(result, binding);
    },

    async applyPaymentQueryResult(result, binding) {
      const app = resolveApp();
      if (binding && !sameAuthBinding(app, binding)) throw new Error("auth changed");
      if (!this._active) return result;
      const refresh = this.loadDetail();
      const readVersion = this._requestVersion;
      const confirmedRead = await refresh;
      if (binding && !sameAuthBinding(app, binding)) throw new Error("auth changed");
      if (!this._active) return result;
      const detail = this.data.detail || confirmedRead;
      const status = detail && detail.order.paymentStatus;
      const terminal = isTerminalPaymentStatus(status);
      // A pull-down or on-show read can supersede the query's read. Preserve the
      // accepted order snapshot and only grant a retry from this query's own read.
      let message = queryMessage(result);
      if (status === "paid_confirmed") {
        const order = detail.order;
        if (order.refund) {
          message = order.refund.statusLabel + "。请查看退款明细。";
        } else if (result.next_action !== "refund_processing") {
          message =
            order.participationStatus === "cancelled"
              ? "支付已确认，报名已取消。请查看最新订单状态。"
              : queryMessage({ next_action: "payment_confirmed" });
        }
      } else if (status === "settled_zero") {
        message = "优惠后零元结算已确认，请查看报名状态。";
      } else if (status === "closed_unpaid") {
        message = queryMessage({ next_action: "payment_closed" });
      }
      this._freshRetryPermit =
        !terminal &&
        readVersion === this._requestVersion &&
        result.retry_payment_allowed === true &&
        confirmedRead?.order.canPay &&
        binding &&
        binding.principalId
          ? {
              principalId: binding.principalId,
              orderVersion: confirmedRead.order.orderVersion,
              payableCents: confirmedRead.order.payableCents,
              expiresAt: Date.now() + 10000,
            }
          : null;
      this.setData({
        prepayRetryAvailable: false,
        paymentNeedsQuery:
          !terminal &&
          !this._freshRetryPermit &&
          !["payment_confirmed", "payment_closed", "refund_processing"].includes(
            result.next_action,
          ),
        paymentMessage: message,
      });
      return result;
    },

    openRegistration() {
      const registrationId = String(
        this._freeRegistrationId ||
          (this.data.detail && this.data.detail.order.registrationId) ||
          "",
      ).trim();
      if (!registrationId || typeof wx === "undefined" || typeof wx.navigateTo !== "function") {
        return;
      }
      wx.navigateTo({
        url: `/pages/registration-detail/index?registration_id=${encodeURIComponent(registrationId)}`,
      });
    },
  };
}

if (typeof Page === "function") Page(createOrderDetailPageDefinition());

module.exports = { createOrderDetailPageDefinition };
